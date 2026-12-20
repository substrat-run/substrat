# 3. Vägen för ett anrop

Någon öppnar en webbläsare, skriver ett värdnamn och klickar på en knapp som skapar en
arbetsorder. Det här kapitlet är varje hopp mellan det klicket och den committade raden, i
ordning.

Det är kapitlet som referensen saknar. [Router](/platform/router) slutar vid
tjänstebindningen. [`@substrat-run/vertical-host`](/reference/vertical-host) börjar vid
`/internal/*`. [Operations & the scope host](/concepts/scope-host) börjar vid `invoke()`.
Var och en beskriver sitt eget hopp väl, och ingen av dem beskriver skarvarna, så här är de.

```
browser
  │  https://acme-north.example.com/api/invoke
  ▼
[1] router worker            hostname → (tenant, scope, app, surface)
  │  x-substrat-tenant / -scope / -surface / -vertical / -router
  ▼
[2] dispatch                 env.DISPATCH.get(deploymentRef)
  │
  ▼
[3] the app's door           readRoutedNode → authenticate → principal → join
  │
  ▼
[4] CloudflareScopeHost      lifecycle gates → lazy migrate → mint stub
  │  stub.invoke('workorder/create', input)
  ▼
[5] ScopeDO                  queue → transaction → parse → guards → handler
  │
  ▼
[6] post-commit              outbox → consumers
  │
  ▼
response                      x-substrat-request-id: <the request's id>
```

## [1] Routern hittar dörren

> **Målarkitekturen.** Den delade hemlighet som det här avsnittet beskriver håller på att
> ersättas av ett signerat kuvert, med bara publika nycklar i appen.
> [What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#3-between-apps-one-door-one-envelope-one-dependency)
> (på engelska).

En worker står framför varje app. Hela dess uppgift är att göra om ett värdnamn till ett mål
`(tenant, scope, app, surface)` och skicka vidare.

**Den läser rutten ur en kopia vid kanten, inte ur katalogen.** Katalogen publicerar varje
rutt, och varje apps policy för servering, till ett nyckel–värde-namnområde som routern
läser: först sitt eget minne, sedan kanten, och först därefter katalogen själv. Den
ordningen är hela designen, och den mättes fram. En router långt från det enda objekt som
håller katalogen fick betala ungefär 290 ms i median för att slå upp en rutt, och katalogen
tog emot ungefär tjugo anrop för bokföring för varje anrop den serverade. Att läsa vid kanten
kostar högst två läsningar för ett kallt anrop och ingenting för ett varmt.

Kopian litar man aldrig på, den räknas bara om. Triggers på tabellerna som en rutt läses från
lägger till de berörda nycklarna i en utkorg i samma transaktion som skrivningen, så en
skrivväg som läggs till senare fångas utan att någon behöver komma ihåg det. En tömning räknar
om varje nyckel från katalogen, jämför den med det som senast publicerades, och skriver eller
raderar vid kanten bara när något ändrats. En återställd katalog publicerar om det den
återställde och raderar det den inte längre håller.

Att inte cacha en rutt var tidigare ett avsiktligt val, eftersom en cachad rutt som fortsätter
att servera en avstängd tenant gör avstängningen trubbig, och avstängning är ett skarpt vapen
– det är det du tar till när en kund måste sluta serveras *nu*. Därför har cachen en gräns, och
gränsen är designens egen: **ungefär fyra minuter** (tre i routerns minne, en i kantens cache
och en publicering på under en sekund), inom ett löfte om fem minuter för att en ändring i
routningen eller en avstängning ska märkas. Ett värdnamn vars tenant eller scope är avstängt,
arkiverat eller håller på att raderas publiceras som en vägran, så routern vägrar utan att
fråga någon. Och appen väntar inte fyra minuter: plattformen levererar den nya livscykeln till
den driftsättning som serverar scopet, och den vägrar scopets arbete från det ögonblicket,
oftast inom en sekund. Läsmodellen är reservskyddet.

Två sorters rutter når aldrig kanten. En rutt vars data är bunden till en jurisdiktion läses
från katalogen varje gång, eftersom kanten inte har någon jurisdiktion. Och ett värdnamn som
inte är aktivt, till exempel en domän vars DNS fortfarande valideras, har ingen post alls, så
det är helt enkelt okänt och får svaret "No application is configured for this hostname."

Lägg märke till vad routern med avsikt inte kan göra. Den binder det som vidarebefordringen
behöver – ruttkopian och katalogen den läser, och dispatch-namnområdet den skickar vidare
till – och **inget namnområde `SCOPE`**. Den löser upp namn; den har inget sätt att öppna ett
scopes databas. Den gränsen är ett faktum om driftsättningen, skrivet i dess
wrangler-konfiguration, inte en regel som någon följer. Att ge routern hela scope-värden
skulle ha sparat en fil och gett den worker som löser upp namn makt över varje tenants data.

### Förtroendegränsen

Routern skickar vidare med upplösningen i headers:

```
x-substrat-tenant:   01J8F...
x-substrat-scope:    01J8G...
x-substrat-surface:  app
x-substrat-vertical: fsm
x-substrat-router:   <shared secret>
```

Appen litar på dem **helt och hållet** – de anger vems data den ska servera. Två saker gör
det säkert, och båda krävs:

1. **Appars workers har ingen publik rutt.** `workers_dev: false`, ingen rutt; de nås bara
   genom tjänstebindning eller dispatch från routern.
2. **`ROUTER_SECRET`** – samma värde på routern och på varje app, som skickas som
   `x-substrat-router` och kontrolleras av `readRoutedNode` i `@substrat-run/vertical-host`.

Den andra finns för att den första är ett faktum om driftsättningen, och `workers.dev` är
påslaget som standard. En bortglömd inställning gör (1) falsk utan att något i koden märker
det, och följden är en läsning över tenanter.

Båda halvorna **misslyckas stängt**. En router utan `ROUTER_SECRET` svarar 500 på allt. En
app som driftsatts utan en vägrar varje intygad nod med ett `RouterAssertionError` i stället
för att lita på osignerade headers – tidigare litade den på dem som standard, vilket betydde
att en worker som saknade sin hemlighet tog emot en förfalskad tenant från vem som helst som
kunde nå skriptet direkt. Det enda sättet att välja bort detta är `ALLOW_DEV_NODE`, som
namnger en lokal instans utan routning och inte autentiserar någon.

Och routern **tar bort varje inkommande `x-substrat-*`-header efter prefix** innan den sätter
sina egna, så en klient kan inte förfalska en nod genom att helt enkelt skicka en. Att ta bort
efter prefix i stället för efter namn är det som gör att en intygad header som läggs till
senare inte kan öppna hålet igen. Tre har lagts till sedan dess: `x-substrat-geo-country`,
`-region` och `-continent`, en grov plats för anropet som en worker bakom dispatch inte kan
läsa själv, och aldrig finare än en region. De sätts efter borttagningen, så en anropares
egen kopia når aldrig appen, och de bär ingen befogenhet.

Routern startar också ett **spår**. Ett anrop bär en standardiserad `traceparent`, och dess
spår-id skrivs på loggraden för varje app som anropet berör, genom peer-anrop, anrop till
lager och anrop till kopplingar (kapitel 12). Ett korrekt formaterat inkommande spår
fortsätter under ett eget spann i routern; allt som är felformaterat startar ett nytt.
Ingenting avgörs av det: det är ett id för att koppla ihop saker, inte signerat, och inget
anrop till en tredje part bär det.

## [2] Dispatch

Med ett mål i handen väljer routern en worker.

Om den upplösta rutten bär ett `deploymentRef` – handtaget i Workers for Platforms för
scopets bundna version – skickar den in i namnområdet: `env.DISPATCH.get(deploymentRef)`. Det
är så appar som kunder har skickat upp nås, och det är den normala vägen. Om det inte finns
någon bunden version faller den tillbaka på en statisk tjänstebindning `VERTICAL_<SLUG>`,
den ursprungliga formen, som finns kvar för rutter från tiden före registret.

Varje dispatch bär också den versionens **policy för utgående trafik** – den deklarerade
tillåtelselistan för utgående anrop från manifestet – som lämnas till egress-workern genom
dispatch-bindningens parametrar för utgående trafik. Routern tittar aldrig på listan;
upplösningen tog fram den och egress-workern upprätthåller den. Kapitel 5 tar upp det där
kopplingarna gör det.

Två fakta följer av att dispatch sker på `deploymentRef` och inte på appens namn. Varje scope
är bundet till en *version*, så två scopes i samma app kan köra olika kod samtidigt – det är
det som över huvud taget gör förhandsversioner och stegvisa utrullningar möjliga (kapitel
10). Och routern kontrollerar inte jurisdiktionen igen: var datan bor är fastlagt av
konfigurationen före den här workern och av var scopets DO placeras efter den, och en tredje
kontrollpunkt här skulle bara kunna säga emot de två.

## [3] Appens dörr släpper in en person

Nu är vi inne i appens egen worker, en vanlig Hono-app. Det första som registreras på den är
anropsloggen, som skriver en rad stämplad med tenanten för det här anropet under anropets
**anrops-id**: det id som varje händelse som anropet skickar kommer att bära, och det som
svaret lämnar tillbaka i en header `x-substrat-request-id` (kapitel 12). Loggen kommer först
eftersom Hono kör hanterare i den ordning de registrerades, och en logg som monteras under en
rutt kan inte se den rutten.

Allt mellan den raden och scopet är **dörren**, `workerDoor` från
`@substrat-run/vertical-host`. En app skriver inte den här filen. Dess ingång för workern
**genereras** från den modell som den redan deklarerar, den sista länken i den kedja som
skapar dess migreringar, dess OpenAPI-dokument och dess klient: scope-klassen med dess
behörigheter, anropsloggen monterad först, inloggning genom standarddörren, de deklarerade
operationerna och en vägran för varje annan plattformssökväg. Varje app i plattformens eget
kodförråd och mallen som `npm create substrat` delar ut körs på en sådan, och `substrat push`
vägrar en deklarerad ingång som skiljer sig från det som den fastlåsta generatorn skulle
skapa. En handskriven `src/worker.ts` går fortfarande att driftsätta: att vägra en är frivilligt
än så länge. En app som behöver en rutt som en operation inte kan beskriva, till exempel en
filnedladdning, deklarerar en ruttmodul, som ingången monterar efter loggen och
inloggningsdörren och före operationerna. Den rutten står utanför klienten, OpenAPI-dokumentet
och varje grind som läser modellen, och det är dess pris. Dörren gör sedan samma få saker för
varje app, i ordning.

**Den läser den intygade noden.** `readRoutedNode(request.headers, { expectedSecret })`
returnerar `(tenantId, scopeId, surface, verticalSlug)` eller kastar ett fel. Det är appens
sida av kontraktet med routern, och den ligger i delad kod eftersom varje app behöver den
och ingen av dem borde behöva räkna ut på nytt hur man litar på den.

**Den autentiserar anroparen.** Det är här OIDC sker: en sessionskaka, eller en
omdirigering för inloggning till den utfärdare som dashboarden levererade för den här
installationen, och tillbaka. Appen är en förlitande part och har inget eget lager av
inloggningsuppgifter. Det den får tillbaka är ett subjekt, och, när utfärdaren har verifierat
en, en e-postadress.

**Den kopplar subjektet till en principal.** Det autentiserade subjektet är ännu ingen
identitet i det här scopet. Tenantens identitetskatalog löser upp det till ett `PrincipalId`,
eller till ingenting, och då har personen autentiserat sig korrekt men får ändå inte göra
någonting alls. Kapitel 6 handlar om den gränsen. Sätten som en person går från "ingen" till
en principal sker nu här, vid dörren, i stället för i varje apps egen kod:

- **Ägaren** tar ägarplatsen, en gång, med den adress som platsen reserverades för när
  tenanten skapades, eller med en länk för att göra anspråk från dashboarden.
- **En inbjuden person** släpps in med den adress som deras utfärdare har verifierat. Dörren
  hittar den öppna medlemsinbjudan som namnger den adressen i det här scopet, och binder
  inloggningen till den principal som inbjudan skrevs för. Ingen hemlighet skickas med e-post,
  eftersom ingen behövs: utfärdarens verifiering är beviset.
- **En person som en annan app äger** släpps in genom att dörren frågar den appen vem de är.
  Det är pluginets dörr, och kapitel 8 följer den.
- **Någon som registrerar sig själv**, där appen deklarerar det. `substrat.entry.signUp`
  namnger en roll, och en person vars utfärdare har verifierat deras adress får placera sig
  själv i den, men bara när inget annat släpper in dem: ingen befintlig bindning, ingen öppen
  ägarplats, ingen inbjudan. Registreringen körs sist, så en inbjudan avgör fortfarande den
  roll som den skickades med.

**Den lägger till en person första gången de kommer.** Om appen namnger sin operation för att
gå med, `workerDoor({ join })`, kör dörren den första gången en person når scopet, och ger dem
sedan de former av entitetstilldelningar som appen deklarerar för en persons egen post, en
gång. Det här var osynligt lokalt länge, eftersom utvecklingsserverns startdata gjorde det, så
en driftsatt ägare kunde logga in och sedan inte skapa någonting. Builder-studions grindar
vägrar nu en genererad app som deklarerar en join utan att namnge den i dörren. Operationen
måste tåla att köras flera gånger. "Första gången" kommer man ihåg per isolat, så den kan
köras två gånger för en person.

Det viktiga med allt detta är att det är *appens* worker, inte kärnan. Substrat har en åsikt
om auktorisering och bara en skarv för autentisering. [Authentication & identity](/concepts/identity)
(på engelska) är den skarven, och dörren är den enda delade implementationen av den.

Samma deklarerade operationer serveras sedan tre gånger om, utan någon extra deklaration: som
REST-rutter som beskrivs av ett OpenAPI-dokument, som en referenssida på `/api/docs`, och som
en **MCP-server på `/api/mcp`**, med ett verktyg per operation som vetter mot HTTP. En
AI-agent som håller en användares token kan göra exakt det som användaren kunde göra med
`curl`, bakom samma dörr och samma `ctx.check` inne i operationen. Att exponera en operation
är inte att auktorisera den. Ett nekat verktygsanrop kommer tillbaka som ett verktygsfel som
agenten kan läsa, inte som en misslyckad session.

Bredvid detta monteras plattformens egna administrativa rutter i ett anrop,
`mountPlatformSurface(app, deps)`, vars krokar dörren fyller i. Det äger varje `/internal/*`-rutt
som kontrollplanet anropar för att skapa, stämma av, ta ögonblicksbilder av, exportera,
återställa och konfigurera den här installationen, bakom en grind med en plattformshemlighet
som misslyckas stängt när hemligheten saknas. De ligger inte på den väg som en användares
anrop tar; de är hur kapitel 10 och 15 når in.

## [4] Att få en stub till ett scope

```ts
const stub = await host.getScope(principal, tenantId, scopeId);
```

`CloudflareScopeHost` är samordnaren. Den är **tillståndslös**, byggs om för varje anrop, och
gör två saker innan den lämnar tillbaka en stub.

**Grindar för livscykeln.** `validateScopeAccess(tenantId, scopeId)` vägrar ett scope som inte
går att servera och en tenant som inte går att servera – avstängd, under radering, arkiverad,
bortrensad eller helt enkelt inte i den här tenanten. Där värden har katalogen bredvid sig
svarar katalogen. En uppskickad apps värd har ingen, så den läser den livscykel som
plattformen senast levererade till scopets egen lagring, bedömd med samma regel från kärnan, i
katalogens ord. Det här är vägen som misslyckas stängt, och det är här som avstängningen
faktiskt biter: det är den enda grind som en timer, ett nytt försök eller en schemaläggning
någonsin möter. Ett fel här kastas vidare; det finns inget nedgraderat läge.

**Lat migrering.** `migrateAndRecord(scopeId)` ber scopet att ta sig till den aktuella
migreringsfronten. Migreringar körs inte vid driftsättning över hela flottan; varje scope
migrerar **när det vaknar**, inne i sin egen serialiseringsdomän, första gången någon rör det
efter ett versionsbyte. Om det kastar ett fel gör en samordnare som har katalogen ett försök att
skriva in *varför* i den – och kastar sedan det ursprungliga felet vidare, med avsikt, eftersom en
trasig skrivare inte får ersätta ett migreringsfel som går att felsöka med ett som förvirrar. Ett
scope vars migrering misslyckades misslyckas stängt och serverar ingenting. En driftsatt apps
samordnare har ingen katalog, så där skrivs ingenting och felet är allt som finns.

Först då skapas stubben. **Att hålla stubben är behörigheten att prata med det scopet** – men
det är inte behörigheten att göra något särskilt, och scopet kontrollerar varje anrop igen
oavsett.

`getScope` är också den enda dörren som kan ge en operation den adress som utfärdaren har
verifierat för anroparen, genom en parameter som ingen annan dörr har. Operationen läser den
som `ctx.verifiedEmail` (kapitel 4). En dörr som glömmer att skicka den får `null`, och en
operation som behöver den misslyckas stängt i stället för att falla tillbaka på en adress som
någon har skrivit in.

## [5] Inne i Durable Objectet

`stub.invoke('workorder/create', input)` är ett RPC-anrop in i scopets eget Durable Object.
Gränsen för strukturerade kloner är det RPC-hoppet. Det här händer på andra sidan, i ordning:

1. **Kön.** Anropet läggs i kö på scopets `OperationQueue`. Det väntar tills operationen före
   det har körts till slutet.
2. **Transaktionen öppnas.** Allt nedan sker inne i `ctx.storage.transaction(async …)` –
   DO:ns motsvarighet till `BEGIN IMMEDIATE`, som rullas tillbaka vid ett fel *även över
   await*.
3. **Operationen slås upp.** Ett namn som `workorder/create` slås upp i modulregistret. En
   modul som tenanten inte har rätt till registrerades aldrig, så dess operationer går helt
   enkelt inte att slå upp – det finns ingen halvt laddad publicerad modul och ingen operation
   som finns men vägrar.
4. **Indata tolkas.** Värden tillämpar modulens deklarerade Zod-schema före varje grind och
   före hanteraren. Hanterare tolkar inte indata för hand. Det sker på *varje* väg in – HTTP,
   test, startdata, schemaläggning – så en deklarerad indata som ingen validerar är omöjlig,
   inte bara avrådd.
5. **Grindar körs.** Manifestets grindar, och varje villkor för samtidighet som anroparen
   skickade (`If-Match` mot en entitets version). Idempotensnycklar löses också här: en
   upprepad nyckel returnerar det ursprungliga resultatet utan att köra något igen.
6. **Hanteraren körs.** Dess första rad är en behörighetskontroll. Kapitel 4 handlar om det
   här steget.
7. **Commit eller rollback.** Vid framgång committas transaktionen – domänraderna,
   händelserna, länkarna, tilldelningarna, allt, atomärt. Vid ett fel är allt borta.

Det finns ett avsiktligt undantag från "vid ett fel är allt borta". **En nekad behörighet
registreras efter rollbacken**, som en egen skrivning, utanför den transaktion som just
försvann. Det är hela poängen: nekandet är just den skrivning som den nekade operationen inte
kunde göra, så att behålla det inne i den återrullade transaktionen skulle radera det enda
beviset på att nekandet skedde. Kapitel 6 återkommer till det.

## [6] Efter commit

I samma ögonblick som transaktionen committas tömmer DO:n sin utkorg till konsumenterna, varje
leverans i en egen transaktion och fortfarande inom den här operationens tur i kön. Det är
kapitel 5, och det är där det mesta av systemets intressanta beteende finns.

Tillbaka hos samordnaren, utanför scopet, körs sedan de utförare och kopplingar som de nya
händelserna gäller. Om operationen skapade plattformsuppdrag flaggar appen sitt svar, så att
routern kan be kontrollplanet att utföra dem direkt (kapitel 5, "knuffen").

Sedan färdas resultatet tillbaka ut: klongränsen, samordnaren, appens worker, JSON, routern,
webbläsaren. På vägen skriver routern sin egen rad för anropet, med status, tid och, där den
kan avgöra det utan att läsa innehållet, svarets storlek i byte.

En vägran färdas samma väg, som ett **problemdokument**: `application/problem+json` med en
`code` från en sluten lista, anrops-id:t och en `type`-URI som leder till en sida om den
koden. Varje yta i plattformen svarar i den formen nu, inte bara de som råkade kasta ett fel.
Undantagen är innehåll som en annan specifikation äger, som OAuth och JSON-RPC, och en grind
håller den listan exakt. Ett fel som ingen fångat blir `internal` utan detaljer, i stället för
en 500 med text. När orsaken kom från ett ställe som anroparen inte har med att göra, till
exempel en annan tenants driftsättning eller en tjänst uppströms, får anroparen en fast mening
och en referens, och texten stannar där bara plattformens personal kan läsa den (kapitel 13).

## Vad den lokala körmiljön gör annorlunda

Ingenting som spelar roll, och det är poängen.

Det finns två lokala körningar, och de svarar på olika frågor.

`substrat serve` kör appens genererade ingång i **workerd**, under projektets egen wrangler
och den driftsättningskonfiguration som `substrat push` härleder, så koden som svarar på en
laptop är den kod som svarar i den driftade miljön, och ingen skriver en node-server. Den gör
sedan plattformens del själv, över ingångens egna `/internal/*`-rutter, i den ordning som en
förhandsversion med startdata får den: den skapar ett scope, placerar exempelvärlden och pekar
inloggningen mot utvecklingsutfärdaren, så att inloggningen är hela den OpenID-rundtur som en
driftsättning gör. `substrat serve --peer ../todo` serverar två appar sida vid sida och för
anrop mellan dem.

Under båda körningarna har scope-värden två adaptrar. I den rena SQLite-adaptern är ett scope
en fil i stället för ett Durable Object, samordnaren körs i processen i stället för över ett
RPC, och det finns ingen router – du adresserar instansen direkt med `ALLOW_DEV_NODE`. Kön,
klongränsen, transaktionernas semantik, den lata migreringen, adresseringen som misslyckas
stängt och de stämplade kuverten är desamma, eftersom samma
[konformitetssvit](/reference/contract-tests) går grönt på båda, oförändrad, i Node och i
riktig `workerd` mot riktiga Durable Objects. Ingen av sidorna är en attrapp.

Den likvärdigheten är det som gör lokal utveckling deterministisk och CI fri från molnet, och
det är skälet till att en app flyttar från en laptop till Cloudflare utan någon kodändring.

---

**Nästa:** [Vad en hanterare får och inte får göra →](/sv/bok/04-inside-an-operation)
