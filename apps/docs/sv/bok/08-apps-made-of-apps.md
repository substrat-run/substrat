# 8. Appar byggda av andra appar

Kapitel 7 höll sig inuti ett scope. Publicerade moduler och appen som sätter samman dem är alla
moduler registrerade i samma databas. De delar en transaktion, de läser aldrig varandras tabeller,
och de samarbetar genom anrop och händelser som kärnan förmedlar.

De flesta tenanter kör dock mer än en app, och plattformen behandlar det som en form snarare än en
tillfällighet. En app kan hämta sina personer från en annan i stället för att hålla egna. Den
första appen kan anropa den andra **som den inloggade personen**, och inte som sig själv. En tredje
app kan skapa hela tenanter åt sina kunder. Det här kapitlet handlar om gränsen mellan appar: vad
som passerar den, som vem, och vad som inte gör det.

## Två gränser, och vilken du drar

Det finns två ställen att lägga en bit kod på, och skillnaden mellan dem är inte vad koden kallas.
Det är vad koden delar med sina grannar.

| | En modul bredvid din, i ett scope | En annan app, i sitt eget scope |
|---|---|---|
| Databas | Samma | Sin egen |
| Transaktion | Delad: en commit eller ingen | Separat: ingen distribuerad rollback |
| Driftsättning och version | En push, en låsning | Pushas, låses och lyfts för sig |
| Vem den agerar som | Anroparen, under anroparens kontroller | En appidentitet, eller en person genom delegering |
| Personuppgifter i händelser | Vanliga, inuti scopet | Bara `piiClass: 'none'` passerar |
| Tredjepartskod | Körs med din | Körs i sin egen driftsättning |

I de fem begreppen är det här en sorts kod, **modulen**, och en sak som driftsätts, **appen**: en
uppsättning moduler i fasta versioner, med workern runt dem, rutterna, inloggningsdörren
(kapitel 3), skärmarna och driftsättningen. En publicerad modul och din egen modul är samma sorts
sak. Det som skiljer är gränsen, och egenskapen som är värd att behålla står i högra kolumnen,
sista raden: kod som någon annan skrev körs i sin egen driftsättning, med sina egna migreringar
och sin egen sprängradie, och når din bara genom en dörr som kontrollerar.

Kanten mellan två appar är ett **beroende**. Designen skriver den som en deklaration som båda
apparna gör, där de kontrakt som används och hur namnges. Den enda deklarationen är inte byggd: i
dag skriver en app samma kant som flera, de anrop den gör, de händelser den importerar och
exporterar, appen den hämtar sina personer från och de delegeringar den tar emot, och vart och ett
av dem nedan är en av de där.

Så den praktiska frågan är inte "modul eller app". Den är "behöver det här dela min
transaktion?" Ett tillägg som du skriver själv och säljer per kund gör oftast det. Behåll det i
din app och spärra det med en rättighetsnyckel (kapitel 14). En andra app betalar för sitt
oberoende. Kontaktuppgifter passerar inte i händelser, en anslutning tillhör en app så att en kund
kan behöva ansluta samma system två gånger, och de två apparna driftsätts var för sig. Ta till en
när det är oberoendet du vill ha: en annan ägare, en annan utgivningstakt, eller kod som du inte
skrev.

## Mellan appar: ett anrop frågar, en händelse meddelar

Tänk dig en tenant som kör ett CRM och en app för styrelserummet. Styrelserummet behöver visa
aktuell kundinformation och reagera när CRM:et registrerar en ny kund. Båda apparna tillhör samma
tenant, men var och en äger en egen scope-databas. Att installera dem tillsammans skapar ingen
delad transaktion och ger ingen åtkomst till varandras SQL.

Det finns två vägar över den gränsen:

| Det styrelserummet behöver | Mekanism | Det den får |
|---|---|---|
| Ett svar nu: ”visa mig den här kundens aktuella uppgifter” | Ett **peer-anrop** från värdkod | Målets operationsresultat, eller dess nekande |
| Att begära en operation inifrån sin egen transaktion | Ett **köat peer-anrop**, skrivet som ett plattformsuppdrag | Ett anrops-id nu; ett utfall efter leverans |
| Att underhålla en egen vy av fakta som CRM:et publicerar | En **händelseimport** | Exporterad historik, sedan efterföljande händelser, från sin sparade position |

Ett anrop väljer en operation. En händelse meddelar ett faktum som redan har committats. Båda
använder plattformens identitet för en app. Inget av dem gör anroparen till den inloggade
personen, och inget av dem låter två databaser committa atomiskt.

### Följ ett peer-anrop

Styrelserummets server ber CRM:et om `customer/get`. Tre beslut fattas på olika ställen, vilket
är varför ”jag deklarerade den andra appen” bara är en del av uppsättningen.

<CommunicationFlow kind="peer" />

Först deklarerar **anroparen** `substrat.dependencies: [{ "app": "acme/crm" }]` i sitt paketmanifest. Det säger
vart dess värdkod tänker anropa. Det ger ingenting i CRM:et.

För det andra identifierar **plattformen** anroparen utifrån dispatchen och slår upp en
CRM-instans i samma tenant. Den litar inte på en identitet eller ett tenant-id som skickas med i
anropet. Med en enda giltig primär, aktiv instans sker valet automatiskt. Med flera måste en
teamadministratör binda målet på den anropande appens sida. Det valet tillhör just den anropande
instansen. Ett bundet mål som inte är tillgängligt nekar; plattformen byter aldrig tyst ut det
mot ett annat. Förhandsversioner och forkar kan inte delta.

För det tredje deklarerar **målet** att styrelserummet är en peer och får anropa den operationen.
`peersDeclaredBy(crmOperations, { 'acme/board-room': ['customer/get'] })` härleder
behörighetsnycklarna från operationsdeklarationen. Målet placerar de tilldelningarna som
`vertical:acme/board-room`, och operationen gör sina vanliga behörighetskontroller. Deklarationen
och dess nycklar syns i `PERMISSIONS.md` för granskning.

Den resulterande aktören i granskningen är `{ vertical, scope }`: den här appen, från den här
instansen. Styrelserummet äger fortfarande beslutet om vilka av dess användare som får utlösa
anropet. En peer-tilldelning begränsar sig inte automatiskt till den användarens behörigheter i
CRM:et.

Värdkod använder `peerClient('acme/crm').invoke('customer/get', input)`. En operation, en
konsument eller en schemaläggning kan inte använda den nätverksvägen inifrån sitt scope. Den
skriver i stället ett plattformsuppdrag av typen `peer-invoke` med `ctx.requestPlatform`, i samma
transaktion som sina egna rader. En rollback tar bort begäran också. Efter commit levererar
plattformen den minst en gång, med anrops-id:t som idempotensnyckel. Det id som returneras är ett
kvitto på att den köats; läs plattformsuppdragens journal för utfallet, som är ett av tre:
**accepted** medan den står i kö, **done** med målets operationsresultat, eller **refused** med en
kod som säger varför, oavsett om det var plattformens spärrar eller målets dörr som nekade.

Det finns en tidsdetalj som är värd att säga rakt ut: **ett köat anrop slår upp sitt mål vid
varje leveransförsök**. Om en administratör ändrar bindningen mellan köläggning och leverans går
det köade anropet till den nyvalda instansen. Anrops-id:t tar bara bort dubbletter på den instans
som registrerade det: om den första instansen körde operationen och försöket sedan misslyckades
innan plattformen registrerade framgången kan ett nytt försök efter en ombindning köra operationen
igen på den nya instansen. Ett arbetsflöde som spänner över båda apparna måste representera
väntande, lyckat och misslyckat arbete i sina egna poster; det finns ingen distribuerad rollback om
den andra appen nekar.

Tenanten kan stänga av en peer i det mottagande scopet. Nästa anrop nekas, och att provisionera om
eller återställa en gammal säkerhetskopia kan inte i tysthet återställa den befogenheten. Det här
är en paus i behörigheten, inte en installation som saknas. Dashboarden håller isär de
tillstånden. [The peer-call reference](/guide/architecture#calling-another-vertical-the-peer-door)
(på engelska) har de fullständiga deklarationerna och ett körbart exempel med två appar.

### Följ en exporterad händelse

Anta att styrelserummet håller räkningen på hur många kundposter som skapats i varje
affärskategori. CRM:et kan publicera ett medvetet icke-personligt faktum för det syftet. Det får
inte lägga ett namn, en e-postadress eller andra personuppgifter i den händelsen och bara märka den
`none`. Klassificeringen är ett löfte som producenten ger, inte ett tvättfilter.

Producenten deklarerar den händelsetyp som den **exporterar** och den behörighet som krävs för att
läsa den. Konsumenten deklarerar producenten, typen och den `schemaVersion` som den **importerar**,
och registrerar en importhanterare. Den tolkar nyttolasten med sitt eget schema och uppdaterar sina
egna tabeller. En vanlig skickad händelse utan exportdeklaration stannar lokalt.

<CommunicationFlow kind="events" />

Det viktiga nya objektet är **läspositionen**: den sista position som nåtts i producentens
händelseström. Den bor i konsumentens databas, bredvid de data som härletts från strömmen.
Plattformen frågar efter den positionen, läser exporterade händelser efter den genom producentens
egen kod, och levererar satsen genom konsumentens peer-dörr.

Befogenheten kontrolleras i **båda riktningarna**. Konsumenten behöver exportens läsnyckel i
producentens scope. Producenten behöver mottagarens deklarerade peer-befogenhet för att komma in i
dess importhanterare. Hanteraren agerar som den producerande appen och dess kontroller är på
riktigt. Plattformen transporterar faktumet; den avstår inte från någon av apparnas kontroller.

Varje hanterares skrivningar och dess rad i leveransjournalen committas tillsammans i det
mottagande scopet. Först efter att satsen bearbetats flyttar konsumenten fram sin läsposition. En
upprepad leverans hittar journalraden och hoppar över hanteraren. Det ger en committad effekt per
händelse och modul vid vanlig leverans, även när transporten upprepar sig. Det sträcker inte ut
producentens transaktion in i konsumenten.

Nu följer felfallen av var bokmärket bor:

| Situation | Vad som händer |
|---|---|
| Konsumenten installeras senare | Den börjar från början av den sparade exporterade historiken. |
| Någon av peerna stängs av | Kanten pausas; läspositionen ligger kvar och kön väntar. |
| Leveransen når inte en driftsättning | Kanten rapporterar fel; plattformen kan försöka igen från den sparade positionen. |
| En hanterare kastar | Dess skrivningar rullas tillbaka, en obeställbar post registreras, och senare händelser kan fortsätta. Att vänta försöker inte den hanteraren igen. |
| Konsumenten återställs till en tidigare punkt | Dess data och läsposition spolas tillbaka tillsammans; leveransen kommer ikapp. |
| En operatör spelar uttryckligen upp ett intervall igen | Leveransposterna för det intervallet arkiveras och rensas; hanterarna körs igen och kan skicka nya effekter. |

Bara händelser med `piiClass: 'none'` passerar den här strömmen. En radering i det producerande
scopet kan inte nå en kopia som en annan app har härlett. En styrd peer-läsning är vägen för
aktuella personuppgifter; att spara dess resultat skapar ett separat ansvar i den mottagande appen.
Producentens aktör och auktoriseringsposter följer inte heller med i ett exporterat kuvert.
Importen behåller källans identitet, och `causedBy` låter en orsaksvandring säga var kedjan
fortsätter i den andra appen.

Leveransen matchar **typ och schemaversion**. En som inte matchar hålls inne och blir obeställbar
utan att nyttolasten visas för hanteraren. Klassificerade händelser, händelser som inte går att
avkoda och händelser över hoppgränsen hålls också inne, och läspositionen flyttas förbi dem. Det
skiljer sig från en pausad kant, som behåller sin position. En kedja kan passera högst åtta
appgränser, så två appar kan inte fortsätta skapa arbete åt varandra i all evighet.

### Snabb leverans, och löftets gränser

Den driftade transporten är implementerad. Ett svar som gått genom routern och committat
exporterade händelser kan sätta en exportflagga; routern returnerar svaret och knuffar igång en
hämtning från plattformen. Workerns hjälpfunktion `kickFlags` kopplar in det bredvid flaggan för
plattformsuppdrag från kapitel 5. Knuffar slås ihop per producent med ett fönster på fem sekunder
och en efterföljande genomgång som fångar arbete som committats under en topp. Det schemalagda
svepet är fortfarande skyddsnätet.

En händelse som committats av en schemaläggning, ett peer-anrop eller en annan import har inget
svar från routern att flagga, så den väntar på svepet. ”Oftast sekunder” är användbart; ”varje
händelse direkt” vore en felaktig garanti.

Leveransmäklaren från kapitel 5 är byggd för att bära exporterade händelser också, från mäklare
till mäklare via routern: en händelse passerar bara när producentens egen exportläsning släpper
den, så exporter, läsnyckeln, klassificeringen och versionen avgör en skjuten händelse precis som
de avgör en hämtad, och varje hopp tar bort dubbletter efter meddelandets id. Ingen driftsättning
har fått det reläet än, så det är hämtningen som beskrevs ovan som körs.

Varje ände av en händelseström är sin apps hemscope i den tenanten: av flera installationer den
äldsta som lever. De andra installationerna skickar och tar emot ingenting. **Instansbindningen för
peer-anrop binder inte också en händelseström.** En kant lämnas olöst när hemscopet inte är aktivt
och flera andra installationer är det.

Dashboarden och konsolen visar kantens hälsa: ikapp, efter, pausad, olöst eller otillgänglig. De
erbjuder också omuppspelning och överhoppning. En omuppspelning kör med avsikt hanterarna igen, så
den kräver att man bekräftar den följden; det är inget vanligt nytt försök. CI kontrollerar
exporterade scheman, och ett lyft som tar bort eller versionerar om en export som en annan app
använder kräver en bekräftelse. Det skyddet täcker ännu inte en ändring av `bindScopeVersion` för
ett enskilt scope. Det här är kontrakt för driftsatt kod, inte bara TypeScript-importer mellan
paket i ett bygge.


## En andra app som inte äger några personer

> **Målarkitekturen.** Ett plugin är en andra app i det här kapitlet, och det förblir ett sätt att
> köra ett. Det andra är att ligga inuti värdappen, som ett eget scope som värdens hemscope äger,
> så att pluginet inte behöver något eget skript och inget eget personkontrakt.
> [What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#1-the-model-and-its-words)
> (på engelska).

Peer-anrop och importer agerar båda som en *app*. Styrelserummet ovan äger fortfarande sina
personer. Det loggar in dem, bjuder in dem, placerar deras roller. Ett **plugin** är fallet där det
hellre slipper: en andra app som bygger ut den första och bör släppa in exakt de personer som den
första appen släpper in, med roller som följer deras.

Referensparet är `demos/todo` och `demos/notes`. Notes håller anteckningar om Todos uppgifter och
ett delat anteckningsblock. Den har ingen ägarplats, inga inbjudningar och inga egna medlemmar. Vem
som kommer in avgörs i Todo.

### Personkontraktet

Frågan som en app ställer till den andra har ett namn, `identity.person@1`, och den är med avsikt
liten:

- **In:** inloggningen. Utfärdaren, subjektet och den adress som utfärdaren verifierade, eller
  `null`.
- **Ut:** en person, eller ingen. En person är den första appens id för dem, en status (`invited`,
  `active` eller `blocked`) och den första appens rollnycklar.

Inget namn och ingen adress kommer tillbaka från den frågan. Pluginet sparar, per inloggning,
utfärdarens subjekt bredvid person-id:t och deras status, och ett subjekt är utfärdarens
identifierare för en person, som vissa utfärdare gör till en adress. Person-id:t är också
pseudonyma personuppgifter.

Kontraktet har en **andra, valfri fråga** för när en skärm måste visa vem någon är: en profil, det
namn som den första appen ger personen och den adress den har för dem. Pluginets dörr ställer den
varje gång den förnyar ett svar, och plattformen behåller svaret som en **profilkopia** bredvid
inloggningsraderna, utanför varje scope. Modulkod läser den med `ctx.personProfile(principal)` och
har inget sätt att skriva den. Läs den när du visar den och kopiera den aldrig in i dina egna
tabeller: kopian är plattformens för att en radering ska kunna nå den, och ett namn som din modul
har kopierat är ett som ingenting når. En första app som inte besvarar frågan stänger inte ute
någon.

**En radering i den första appen når varje plugin.** När plattformen raderar en person hittar den
varje scope i tenanten vars körande version hämtar sina personer från den raderade personens app,
och ber varje scopes dörr att ta bort personens inloggnings- och platsrader, de roller som placerats
åt dem och profilkopian. Kvittot namnger varje plugin och dess utfall, och ett som inte svarar hålls
som utestående och tillfrågas igen tills det svarar.

Appen som äger personerna implementerar operationen med den indatan och utdatan, deklarerar dess
nyckel `holder: 'system'` så att ingen persons roll kan bära den (kapitel 6), och vitlistar
pluginet som en peer för den. Todos heter `todo/resolve-person`.

### Pluginets dörr

Pluginets halva är en dörr, `admitPerson` från `@substrat-run/vertical-auth/people`, som ett
driftat plugin monterar som `workerDoor({ people: { master, resolveOperation, roles } })`. När en
inloggning som den inte har sett gör ett anrop frågar dörren genom ett peer-anrop och sedan:

- använder den id:t den fick som personens **principal** i pluginet, så att en antecknings
  författare har samma id som personen har i Todo;
- placerar den pluginets egna roller som mappningen `roles` härleder från den första appens
  rollnycklar, och tar bort dem som den inte längre härleder;
- behåller den svaret i 300 sekunder som standard.

| Den första appen svarar | Pluginet |
|---|---|
| en person, `active` | betjänar dem, med de mappade rollerna |
| en person, `active`, inga roller | betjänar dem, och varje operation ger `403` |
| en person, `invited` eller `blocked` | `403`, och tar bort deras roller |
| ingen | `403` |
| ingenting: onåbar, och det sparade svaret har gått ut | `503` |

Två egenskaper är värda att läsa långsamt.

**`ctx.check` gör fortfarande inget nätverksanrop.** Garantin från kapitel 6 är orörd. Frågan
ställs vid dörren, innan en stubbe skapas, och bara när det sparade svaret saknas eller har gått ut.
Inuti operationen är rollerna som dörren placerade vanliga roller i pluginets scope.

**Gränsen för återkallelse är ett tal, och bara ett plugin kan korta den.** En blockering eller en
rolländring i den första appen når pluginet inom det sparade svarets livstid, som är 300 sekunder
om inte pluginet ber om mindre. Det kan bara be om mindre. Pluginet deklarerar hur länge det
behåller ett svar i sin `package.json` (`people.ttlSeconds` i dess `substrat.dependencies`-post för den appen), och `substrat push` nekar
allt över 300. Dörren behåller ett svar så länge som dess egen koppling säger, som upprepar det
deklarerade värdet, och begränsar det till samma tak. En kortare tid köper en snabbare
återkallelse med fler anrop. Ingen händelseleverans är inblandad, så ingen pausad eller överhoppad
kant kan tappa en blockering. Och tabellens sista rad är felläget med avsikt. Utan något färskt
svar och ingen nåbar huvudapp släpps ingen in. Ett avbrott som är kortare än TTL:en märks inte; ett
längre är en `503`, aldrig en gissning.

### En post om något som pluginet inte äger

En anteckning på en Todo-uppgift är pluginets rad om den första appens entitet. Notes behåller
anteckningen och uppgiftens id; Todo behåller uppgiften och vet vem som får se den. Så innan Notes
visar eller lägger till en uppgiftsanteckning ber dess dörr Todo, som den inloggade personen, att
läsa listan eller uppgiften (`todo/get-list`, `todo/get-item`), och svarar `403` när Todo nekar,
likadant för en uppgift som inte finns. Todos `delegations` låter Notes göra det anropet, och Todo
håller det till läsningar (D-96). Modulkod kan inte fråga: en operation har inget nätverk (kapitel 4). Kontrollen sker
vid dörren, och operationen bakom den litar på att dörren frågade.

Den tilliten har en följd som nästa avsnitt stöter på.

## Att anropa pluginet som personen

Att hämta personerna är halva formen. Fram till den här upplagan kunde den första appen bara anropa
pluginet som *sig själv*: ett peer-anrop, med den första appens namn på varje händelse och den
första appens ord för vem personen var. Nu kan den anropa **som personen**, och pluginet kan
verifiera det i stället för att ta det på tro.

Mekanismen är ett tokenbyte enligt OAuth (RFC 8693) i fem steg:

1. **Den första appen behåller en levande token för personen.** Den ber om `offline_access` vid
   inloggning och behåller uppdateringstoken på serversidan, per session, raderad vid utloggning.
   Driftat är det `workerDoor({ refreshTokens: true })`.
2. **Den byter den token hos utfärdaren** och anger pluginets klient som mottagare. Den får
   tillbaka en token vars subjekt är personen, vars mottagare är pluginet, vars aktör är den första
   appen, och som lever i högst fem minuter. En avstängd person nekas här.
3. **Den anropar över peer-transporten** med den token bifogad, och namnger kontraktet den
   använder och en av dess medlemmar i stället för pluginet: `door.peerAs(c, { contract:
   '@notes/notepad@1' }, 'add', { text })`. Plattformen når den installation som den första appens
   installation är bunden till för kontraktet, och kör den operation som installationen erbjuder
   medlemmen genom. Bara detta synkrona anrop kan namnge ett kontrakt: ett köat anrop namnger
   fortfarande en app.
4. **Pluginet verifierar token själv**, slår upp personen genom personkontraktet precis som vid
   inloggning, och kör operationen som dem.
5. **Kärnan håller anropet under ett tak.** Det som delegerades är ett tak som tillämpas på varje
   kontroll, på båda adaptrarna: `ctx.check`, entitetskontroller, läsningar som avgränsas av
   tilldelningar, `canAssign`, vakter och härledda hanterare. Anropet kan göra högst det som
   personen har **och** det som delegerades.

Pluginet väljer att vara med genom att erbjuda ett kontrakt i sitt manifest, som den första appen
använder som personen:

```ts
offers: [{ contract: '@notes/notepad@1', permissions: ['note:read', 'note:write', 'item-note:read'] }]
```

Pluginet namnger ingen app: kunden binder den första appens installation till pluginets för
kontraktet, och bara den installationen får anropa med de nycklarna, och bara för en person. (En
post i `delegations` som namngav den första appen på kanalen `peer` sa samma sak tidigare; erbjudandet
ersätter den, D-89.) Erbjudandet följer med i behörighetsregistret, så den syns i `PERMISSIONS.md` och i ett lyfts
behörighetsdiff. Att låta en annan app agera för dina personer är en vidgning, och kontrollpunkten
från kapitel 6 läser den som vilken annan som helst.

### Taket, och vad det med avsikt lämnar utanför

Notes uppgiftsanteckningar är exemplet som är värt att minnas. De operationerna litar på att dörren
har frågat Todo om personen får se uppgiften. Ett delegerat anrop passerar inte den dörren: det
kommer redan upplöst. Om uppgiftsanteckningar gick att nå under anteckningsblockets nycklar skulle
Todo kunna skriva en anteckning på vilket uppgifts-id som helst, eller läsa varje
uppgiftsanteckning, som vem som helst som är inloggad. Så uppgiftsanteckningar har egna nycklar som
delegeringen inte listar, och genom Todo ger de `403`, även för en administratör som har de
nycklarna.

Den allmänna regeln är densamma: **lämna utanför en delegering varje operation som förlitar sig på
en kontroll som dörren gjorde**, eftersom ett delegerat anrop inte passerar dörren.

### Vad posten säger

Över MCP visar en delegerad anropares `tools/list` bara de verktyg den kan anropa. Det är
presentation, inte auktorisering: ett anrop till ett verktyg som inte listas når fortfarande
operationens egen kontroll, oförändrad.

Ett delegerat anrops händelser och nekanden bär `delegation: { actor }` bredvid personen, som
fortfarande är postens aktör. `readHistory` och `readScopeHistory` returnerar det. Läs `null` som
*ingen agerade för någon*. Det täcker varje händelse som en konsument eller en schemaläggning
skickade, och varje rad som skrevs innan fältet fanns. Ett fält som saknas betyder att en äldre
kärna svarade. Bara aktören sparas. Det delegerade omfånget kan bli kilobyte per rad, och manifestet
och händelsens egen auktoriseringskedja säger det redan.

### Hur länge den kan agera

| Vad som händer | När pluginet slutar betjäna anropet |
|---|---|
| Personen stängs av hos utfärdaren | Vid nästa byte |
| Personen blockeras, eller förlorar åtkomst, i den första appen | Inom personkontraktets TTL |
| Personen loggar ut ur den första appen | Inget nytt byte: uppdateringstoken raderas. En token som redan bytts fungerar tills den går ut |
| Personen loggar bara ut hos utfärdaren | Stoppas inte, precis som för den första appens egen session |
| En token som redan bytts | Användbar resten av sina fem minuter |

Det den inte kan göra alls: agera för någon som aldrig loggat in i den första appen, eller agera
från en schemaläggning utan någon session bakom sig. Ett delegerat anrop är en persons begäran som
en app bär fram, och det måste finnas en person.

### Var pluginets skärmar bor

En person som använder Todo och Notes ser en app, Todo. Todos egen kod ritar det som pluginet
lägger till: en flik för Notes, en **Add note** under varje uppgift. När pluginet inte släpper in
någon ser Todo ut precis som utan pluginet. Lokalt fungerar det eftersom båda API:erna ligger bakom
ett ursprung. Driftsatt är ett plugin ett annat ursprung, och hur ett plugin levererar skärmar in i
appen det hör till är fortfarande en öppen fråga. Kapitel 9 handlar om skärmar; den frågan besvaras
inte där heller.

## En app som skapar tenanter

Det sista upplägget korsar själva tenantgränsen, och bara i en riktning. Vissa produkter är
plattformar: en app, och varje företag som köper den får en egen tenant. Säljarens egen adminapp är
en app i säljarens tenant, och den skapar de andra.

Den gör det med ett plattformsuppdrag (kapitel 5), `provision-tenant`. Varje skapad tenant
registrerar `provisionedByTenant`, och varje senare uppdrag från förvaltaren, som
`set-entitlements`, verkar bara på tenanter som den har provisionerat. Provisionering är en
förmåga som tilldelas. Appen deklarerar `substrat.provisions`, personalen slår på den för den
appen, och en push kan inte ge den till sig själv.

Tre detaljer stänger var sitt fönster som någon skulle kunna använda.

- **Ägaren är den verifierade adressen, utan kapplöpning.** Lägg den adress som den begärandes
  inloggning verifierade, `ctx.verifiedEmail` (kapitel 4), i nyttolasten som
  `instance.ownerEmail`. Bara en inloggning vars utfärdare verifierade den adressen tar den nya
  ägarplatsen. Utan den tar den som loggar in först under de femton minuterna efter
  provisioneringen platsen. Ett provisionerat syskonscope har samma lösning:
  `provision-sibling` namnger `parentScopeId`, och den nya ägarplatsen binds till den inloggning
  som föräldern binder till den ägaren.
- **Den nya tenanten kan logga in hos förvaltarens utfärdare.** Ange en av förvaltarens egna
  autentiseringsservrar för team som `instance.signIn.issuer`. Plattformen registrerar en
  inloggningsklient för tenanten där, levererar den, och listar tenanten på den
  autentiseringsserverns kontosida för dess medlemmar. En utfärdare utanför förvaltarens tenant
  nekas och ingenting skapas.
- **Tenanten får en adress.** `<tenant-slug>-<app-slug>.global.substrat.run`, med ett suffix från
  scope-id:t om namnet är upptaget.

Förvaltaren kan fortfarande inte *se* över tenantgränser. Ingen app kan det, inte heller den här.
En person som hör till flera av förvaltarens kunder växlar mellan dem på autentiseringsserverns
egen kontosida, som bara listar den personens medlemskap. Guiden
[Building a platform](/guide/building-a-platform) (på engelska) går igenom hela mönstret, inklusive
hur man säljer delar av en app per kund.

## Plugin som andra publicerar är planerade, inte byggda

Upplägget som varje plattform till slut vill ha är kunder som skriver tillägg till appen och
installerar varandras. Det innebär att köra en kunds kod mot en annan kunds data, så ett sådant
tillägg måste vara ett **plugin**: en modul som någon annan än appens ägare publicerar, i en egen
driftsättning, som deklarerar vad den behöver från värden och som en kunds administratör godkänner
vid installation. (Ordet *extension* är reserverat för något snävare: något som en person
installerar vid körning, och som bara agerar genom en fullmakt som appen ger det.)

Designen är nedskriven och till största delen inte byggd. Ett plugin ska köras antingen som en egen
app, vilket är vad Notes är i dag, eller inuti värdappen som ett eget scope som värdens hemscope
äger. Värden och pluginet ska mötas genom **kontrakt**: vem som helst får definiera ett, en app, ett
plugin eller plattformen, namngivet av sin ägare och huvudversion som `@owner/name@major`, och
matchat efter form snarare än genom att namnge värden. Inget av det, och ingen listning,
samtyckesskärm eller katalog, finns. Det som finns är en skrivskyddad kontroll som en dashboard kan
göra före en installation, som namnger de appar som versionen redan beror på och tenantens levande
installationer av var och en, och som inte nekar något. Guidens
[extensions section](/guide/building-a-platform#extensions-planned) (på engelska) säger samma sak
högst upp.

Det som också finns är delarna som en sådan sak skulle stå på, och de är det här kapitlet. Kod som
körs i sitt eget scope, en dörr som avgör vem den betjänar, ett kontrakt för personer som den inte
äger, och ett tak för vad en annan app får göra som en person.

## Vad som passerar, i en tabell

| Mekanism | Agerar som | Transaktion | Bär personuppgifter |
|---|---|---|---|
| Peer-anrop | Den anropande appen | Separat | Ja, i svaret, under målets kontroller |
| Köat peer-anrop | Den anropande appen | Köas i din; utförs i deras | Ja, som ovan |
| Exporterad händelse | Den producerande appen | Separat; transport minst en gång, en effekt per händelse | Nej: bara `piiClass: 'none'` |
| Personkontrakt | Pluginet, som frågar | Ingen: en läsning, sparad under en TTL | Pseudonyma: ett id, en status, rollnycklar, sparade bredvid inloggningens subjekt. Profilfrågan lägger till ett namn och en adress, som plattformen sparar. Allt raderas med personen |
| Delegerat anrop | Personen, begränsad av delegeringen | Separat | Ja, under personens egna kontroller |
| `provision-tenant` | Förvaltaren, genom uppdrag | Separat; utfallet skrivs tillbaka | Ägarens adress, tills den tas i anspråk |

---

**Nästa:** [Skärmar →](/sv/bok/09-screens)
