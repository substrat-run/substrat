# 4. Vad en hanterare får och inte får göra

Vi lämnade förra kapitlet ett steg från hanteraren. Det här kapitlet är det steget: vad en
operation får, vad den nekas, och varför varje nekande är värt besväret.

## Kärnytan

En operationshanterare får exakt en sak.

```ts
async function createWorkOrder(ctx: OperationContext, input: CreateInput) {
  assertAllowed(await ctx.check('workorder:create'));

  const id = ulid();
  ctx.sql.exec(
    'INSERT INTO wo_orders (id, title, state, created_at) VALUES (?, ?, ?, ?)',
    [id, input.title, 'scheduled', ctx.now()],
  );
  ctx.emit({
    type: 'workorder.created',
    entity: { entityType: 'workorder', entityId: id },
    piiClass: 'none',
    payload: { id, title: input.title },
  });
  return { id };
}
```

Det är representativt, inte förenklat. `ctx` är hela ytan av befogenheter:

| | |
|---|---|
| `ctx.tenantId` / `scopeId` / `principal` | var det här körs och för vems räkning, bara läsbart |
| `ctx.verifiedEmail` | adressen som anroparens utfärdare verifierade, eller `null` |
| `ctx.requestId` | id:t för anropet, leveransen eller körningen som det här anropet hör till |
| `ctx.sql` | `query` / `exec` mot **det här scopets** databas |
| `ctx.now()` | operationens ögonblick, och den enda klockan |
| `ctx.check(perm, entity?)` | ett beslut om behörighet |
| `ctx.emit(event)` | en domänhändelse, in i utkorgen |
| `ctx.page(entityType, params)` | en sida ur en deklarerad lista: filter, sortering, nyckelmarkör, totalsumma |
| `ctx.search(entityType, term)` | fritextsökning i deklarerade sökbara fält |
| `ctx.versionOf(entity)` | en entitets aktuella version, för villkor med `If-Match` |
| `ctx.link(child, parent)` | en relation mellan entiteter, som aldrig tas bort |
| `ctx.relink(child, from, to)` | samma relation, flyttad till en annan förälder |
| `ctx.grant` / `ctx.revoke` | delning per entitet som en användare startar |
| `ctx.canAssign(roleKey)` | om anroparen har allt som en roll skulle ge |
| `ctx.atomic(fn)` | en deltransaktion |
| `ctx.entitlement(key)` / `entitlements()` | tenantens plan, kvot och utgångsdatum för en modul som den har |
| `ctx.requestPlatform(req)` | be plattformen om en privilegierad effekt |
| `ctx.platformRequests(filter)` | läsa tillbaka vad plattformen gjorde med dem |
| `ctx.sealToConnection(provider, value)` | kryptera ett värde så att bara den kopplingen kan öppna det |
| `ctx.attachments` | filer på entiteter: ladda upp, öppna som ström, skapa en länk för uppladdning eller nedladdning |
| `ctx.storeProof(binding, op)` | kontrollera nyckeln för en operation på ett lager och skapa det engångsbevis som lagrets dörr förbrukar (kapitel 2) |
| `ctx.jobs.start(job, args)` | starta, eller ansluta till, en körning av ett jobb som modulen deklarerar |
| `ctx.personProfile(principal)` | plattformens kopia av en persons namn, där appen tar sina personer från en annan (kapitel 8) |

**En vanlig läsning kräver ändå operationens behörighetskontroll.** `page`, `search` och
`versionOf` står inte för den. Några smalare hjälpfunktioner har nu egna kontroller: delning
kontrollerar delegeringen igen, flytt till arkiv och papperskorg kontrollerar sina deklarerade
nycklar, och läsningar ur papperskorgen kontrollerar befogenheten per rad. De kontrollerna
kompletterar operationens deklarerade auktorisering.

En koppling får något helt annat: en anslutning per anrop, från plattformen, och aldrig en
kontext som den här. Det är värdkodens sak, inte en operations, och kapitel 5 följer den.

Det finns inget `env`. Ingen `fetch`. Inget databashandtag. Ingen `process`. Ingen import av
något som skulle kunna ge en. Befogenheter kommer från `ctx` och ingen annanstans, och det är
den enda mening som resten av kapitlet packar upp.

## Vem som frågar, och vilken adress som är deras

`ctx.principal` är den som operationen körs som. Två nyare fält säger mer om anropet bakom
den.

**`ctx.verifiedEmail`** är den adress som identitetsleverantören verifierade för den här
personen, eller `null`. Bara den dörr som skapar en persons stub kan ge den (kapitel 3). En
anslutning, en fullmaktslänk eller ett peer-anrop kan det inte, av konstruktionen, och ett
delegerat anrop från en annan app svarar `null`, eftersom en delegerad token inte är en
person som gör anspråk på en adress.

Det finns för att alternativet var ett fält `email` i indatan. En app som delar efter adress,
eller lägger till en person med den adress de bjöds in till, behöver veta vem som frågar, och
en operation såg tidigare bara det som anroparen skrev. Därför vägrar plattformen nu den
frestande formen rakt av: **en operation som heter `join` eller `sign-up` och tar indatan
`email` laddas inte.** Vägran ligger i `defineOperations`, så builderns grind, `substrat push`
och varje test möter den innan något körs. Den bedömer operationens *namn*, eftersom
`customer/register` med en adress är personal som registrerar någon annan, och bara namnet
skiljer dem åt. Samma misstag under ett annat namn kommer fortfarande igenom, och därför läser
referensapparna och mallen alla `ctx.verifiedEmail` i stället.

En overifierad adress ger en person en inloggning, aldrig ett medlemskap. Var dock tydlig med
vem som vägrar: plattformen ger hanteraren `null` och den driftade dörren hoppar över sin
automatiska join, men en anropare som har behörigheten kan anropa en exponerad join direkt,
över REST eller MCP. En hanterare som behöver en verifierad adress kontrollerar själv om den
är `null`.

**`ctx.requestId`** är anropets id i en operation, eller `null` vid ett anrop i processen som
inte skickade något. I en konsument är det **leveransens** id, vilket är det ursprungliga
anropets id när händelsen levereras inne i det anropet. I en schemalagd körning är det
körningens. Det är samma id som svarets header bär och som varje händelse och loggrad
registrerar, så en hanterare som skriver en egen diagnostisk rad kan koppla ihop den med allt
annat (kapitel 12).

## `ctx.sql` – och varför det är den enda vägen in

`ctx.sql` är redan inne i ett scopes databas. Den har ingen parameter för tenant eller scope,
eftersom det inte finns något annat den skulle kunna adressera.

Modulkod får inte importera `better-sqlite3`, en adapter, `node:*` eller `cloudflare:workers`.
De flesta av de förbuden är uppenbar portabilitetshygien. **`cloudflare:workers` är det inte,
och det är det skarpaste.** Den modulen exporterar ett underförstått `env`. En enda import ger
modulkoden varje bindning och hemlighet som skriptet deklarerar – inklusive dess eget
Durable Object-namnområde `SCOPE`, som når *ett annat scopes data*, precis där `ctx.sql` inte
kan. Det är en enda import som löser upp den isolering som hela arkitekturen bygger på, och
den ser helt harmlös ut i en diff.

Lintern vägrar den (`node tools/boundary-lint.mjs`, regel R2), och kringkod – startdatan, en
ruttmodul, tester – är undantagen eftersom den inte är modulkod.

En regel inne i `ctx.sql` upprätthålls av **körmiljön**, inte bara av lintern: en skrivning
vars mål är en tabell `_substrat_*` nekas, i båda adaptrarna.

De tabellerna är **ryggraden**: kärnans egna tabeller, som skapas i varje scopes databas bredvid
din moduls. Utkorgen och leveransjournalen (kapitel 5), loggen över nekanden, kön av
plattformsuppdrag, behörighetstuplerna och deras projektioner (kapitel 6), migreringsjournalen,
tillståndet för schemaläggningar, bilagor och idempotensposter finns alla där. Katalogen har en
egen ryggrad, som håller administratörsloggen, åtkomstloggen, identiteter och rättigheter. Bara
kärnan skriver i ryggraden. Att förfalska en rad i den är att förfalska granskningsspåret eller
behörighetsmodellen. Det här är en mekanism i stället för en lintregel, eftersom lintern inte
körs på den driftade vägen för `substrat push`, och en garanti som bara gäller där CI råkar
titta är ingen garanti. Bara skrivningens *mål* bedöms, så
`INSERT INTO my_timeline SELECT … FROM _substrat_outbox` går bra.

Att läsa ryggraden **är** tillåtet, och det finns hjälpfunktioner för det – använd dem:
`readTimeline` och `readHistory` från `@substrat-run/kernel` tar en `EntityRef`, pagineras som
en vanlig listläsning och avkodar kuvertet. `readHistory` returnerar dessutom nyttolasten,
auktoriseringskedjan, stämpeln för personifiering, PII-klassen, den operation som skickade
händelsen och den version som den koden var driftsatt som. För de flesta av dem är ett `null`
ett *faktum* – nyttolasten raderades, ingen personifierade någon, en konsument skickade den –
som en handskriven `SELECT` i stället skulle läsa som data som saknas. Ingen av
hjälpfunktionerna kontrollerar en behörighet; det gör anroparen först, som alltid.

För ett aktivitetsflöde eller en projektion över ett helt scope går `readScopeTimeline` och
`readScopeHistory` igenom alla händelser efter en läsposition, ett händelse-id som inte självt
räknas med. Kontrollera en behörighet för hela scopet innan du exponerar hela den genomgången.
En varaktig läsare sparar **det senast tillämpade händelse-id:t**, inte `nextCursor`: det senare
blir null när läsaren har hunnit ikapp, och att spara det skulle starta nästa genomgång från
början.

## SQL-strängar, och varför det inte finns någon frågebyggare

`ctx.sql` tar en SQL-sträng och en lista med parametrar. Det finns ingen ORM, ingen
frågebyggare och inget typat frågelager som genereras från modellen. Modellen ger tabeller,
migreringar, en API-beskrivning och en webbläsarklient, men inga frågor.

Det kan se ut som något som fattas. Det är ett val, och resonemanget är värt att pröva mot din
egen hotmodell, för skydden är verkliga och det är en lucka också.

**Vad en frågebyggare skulle ge, och var du redan har det.** Byggare gör nytta på tre ställen:
de förhindrar injektion, de sätter samman dynamiska filter, och de döljer skillnader mellan
SQL-dialekter. Här:

- **Bindningen är positionell.** `ctx.sql.query('SELECT … WHERE id = ?', [id])` skickar värdet
  som en bunden parameter, aldrig som SQL-text. Det är samma skydd som en byggare ger, förutsatt
  att värdena läggs i listan.
- **Dynamiska läsningar sätts samman av kärnan.** En lista med filter, sortering och markör som
  användaren väljer är `ctx.page`, som bygger `WHERE`, `ORDER BY`, nyckeljämförelsen och `LIMIT`
  från det som operationen *deklarerade* som filtrerbart och sorterbart, och nekar allt annat
  efter namn. Den fråga som mest frestar folk att sätta ihop strängar är den du inte skriver.
- **Det finns en dialekt.** Båda adaptrarna är SQLite, så det finns ingen dialekt att dölja.

**Varför en injektion går att överleva när den sker.** Allt annat här är försvar på djupet, och
det är djupt:

- **Indata tolkas innan hanteraren körs** (se nedan). Ett `id` som är deklarerat som en ULID kan
  inte komma fram som `1 OR 1=1`.
- **Databasen håller ett scope.** En injicerad sats körs mot en databas som innehåller det
  scopets rader och inget annat. Den kan inte läsa en annan tenant, eftersom det inte finns
  någon annan tenant i filen (kapitel 2).
- **Ryggraden nekar skrivningar oavsett var SQL:en kom ifrån.** Kontrollen av skrivningar till
  ryggraden tolkar varje sats i strängen, även staplade, så ett injicerat
  `; INSERT INTO _substrat_tuples …` nekas precis som ett handskrivet.

**Luckan, uttalad.** Ingenting mekaniskt hindrar en hanterare från att skriva
`` `… WHERE name = '${input.name}'` ``. Ingen lintregel granskar SQL-strängar efter
interpolering. Publicerade moduler interpolerar konstanta kolumnlistor med avsikt, och därför
skulle en grov regel drunkna i falsklarm. "Värdena läggs i listan" är alltså en konvention vid
granskning, inte en mekanism. Och i den lokala SQLite-adaptern nekar kärnan inte satser som
når förbi scopets egen fil, som `ATTACH`. Kontrollen av ryggraden lämnar dem med avsikt till
körmiljön, och i Durable Objects begränsar körmiljön dem. I egendriftad SQLite är ett injicerat
`ATTACH` den enda vägen från ett scopes SQL till en annan fil på samma disk.

Varför ren SQL alls: en migrering är en kontrollpunkt för en människa, och SQL är det en
granskare kan läsa. En fråga i en diff är en fråga, inte en kedja av byggaranrop vars SQL du
måste föreställa dig.

### Två saker som ett test med fyra rader inte fångar

Ett Durable Object nekar en sats som binder fler än 100 parametrar. En lista som byggs för hand
klarar därför varje test med ett litet testdata och misslyckas vid det första driftade anrop
vars lista växte förbi gränsen:

```ts
// fine with 4 ids; a refused statement with 120
`WHERE id IN (${ids.map(() => '?').join(', ')})`
```

`inList` från `@substrat-run/contracts` gör hela listan till **en** parameter, en JSON-array
som läses tillbaka med SQLites egen `json_each`, som fungerar likadant i båda adaptrarna:

```ts
const list = inList(ids);
ctx.sql.query(`SELECT id, title FROM notes WHERE id IN ${list.sql}`, list.params);
```

En tom lista matchar ingenting, där `IN ()` är ett syntaxfel. Den handbyggda formen är
boundary-lint **R12** i modulkod. Testkörningarna i node tillämpar också Durable Objectets
andra gränser på varje sats som adaptern förbereder, och dess tak på 50 byte för ett
`LIKE`-mönster, så att en node-svit misslyckas där produktionen skulle göra det, i stället för
att gå igenom där produktionen vägrar.

Den andra är en export. Korrekt citerad CSV kör ändå en formel: en kontakt som heter
`=HYPERLINK('http://example.net','x')` körs i kalkylarket som öppnar filen. Citattecken
stoppar inte det; en inledande apostrof gör det. `csvTable` gör båda halvorna, och en
handskriven sammanfogning till CSV i modulkod är boundary-lint **R13**.

## `ctx.now()` – den enda klockan

`new Date()` och `Date.now()` bryter mot boundary-lint (R6), samma sorts förbud som `node:*`.

Två skäl, och det andra är det som biter. Först **stabilitet**: `ctx.now()` returnerar samma
ögonblick under hela anropet, stämplat när kontexten byggdes. Två rader som skrivs i en
transaktion kan inte vara oense om när de skrevs, och en händelse kan inte vara oense med
raden den beskriver. Sedan **testbarhet**: allt som verkligen beror på tid – ett
frånvarofönster, en mätperiod, en reservation i en bokning, en tilldelning som går ut – går
inte att testa mot väggklockan utom genom att sova eller krympa fönstret till noll, och båda
ger tester som kontrollerar mindre än de ser ut att göra.

Den rena värden tar en `clock`, så ett scenario använder `manualClock` eller `frozenClock` och
kontrollerar en övergång över tid direkt. Värden för Durable Objects deklarerar
`clock?: never` och menar det: läsningarna som spelar roll sker inne i den ScopeDO som workerd
konstruerar, och dit når inget alternativ på värden. Därför hålls *övergångar när
tilldelningar går ut* mot kontraktet bara i SQLite, och det gäller också *färskhet* hos
fasetter – att en hinks `lastSeen` är dess senaste händelse, något som väggklockan inte kan
skilja från dess första. De är de två sviter som adaptrarna inte delar, av just det skälet, och
det är nedskrivet i stället för tyst tolererat.

Kod som måste läsa den verkliga klockan – en JWT vars `exp` en fjärrserver bedömer – väljer
bort regeln med ett granskningsbart block `boundary-lint-allow R6`.

### Tidsstämplar är text, och med fast bredd

Tidsstämplar lagras som **ISO 8601-text**, aldrig som heltal sedan epoken. `ctx.now()`
returnerar ett `Instant`, och varje `Instant` normaliseras till UTC i exakt en form:
`2026-09-17T08:41:05.123Z`. Förskjutningar räknas om och precisionen är fast på millisekunder,
så varje värde är exakt 24 tecken.

Skälen, i ordning efter hur mycket de spelar roll:

- **Jämförelsen är lexikografisk, och korrekt.** Om en tilldelning lever är `expires_at > ?`,
  en mätperiods stängningshorisont är en strängjämförelse, och `ORDER BY occurred_at` sorterar.
  Text sorteras i tidsordning bara när varje värde har samma zon och samma form, och
  normaliseringen garanterar det. En tidsstämpel med förskjutning som jämförs som text mot en
  med `Z` blir helt enkelt fel, och därför skriver tolken om den i stället för att godta den.
- **Ingen konvention för enheter.** En heltalskolumn kan inte säga om den håller sekunder eller
  millisekunder, och ett system med många moduler får till slut båda.
- **Den läses rätt i en `.sqlite`-fil som någon öppnar för hand**, i en exporterad dump och i
  en händelses nyttolast. Raden och händelsen som meddelar den håller samma sträng.

En rimlig oro med text är att värden byter storlek vid uppdatering, vilket i vissa
lagringsmotorer betyder att rader flyttas och sidor fragmenteras. Det gäller inte här, av två
skäl. För det första gör normaliseringen varje ögonblick lika långt, så att uppdatera
`2026-09-17T08:41:05.123Z` till ett senare ögonblick skriver över 24 byte med 24 byte. Raden
växer inte. (Att gå från `NULL` till ett värde får en rad att växa, oavsett typ.) För det andra
har SQLite ingen heap där man bara lägger till och inga MVCC-versioner av rader. En uppdatering
skriver om posten inne i sin sida i B-trädet, och utrymme som frigörs inne i en sida återanvänds
av den sidan.

Den verkliga kostnaden är bredden. SQLite lagrar ett heltal sedan epoken i 4 byte som sekunder
eller 6 som millisekunder, så 24 byte är fyra till sex gånger så mycket per tidsstämpelkolumn.
Det är en verklig kostnad, den är liten bredvid radens övriga text, och den köper jämförelser
som inte kan bli fel i tysthet.

För datum utan tid, som en födelsedag eller en ledig dag, är kontraktet `calendarDate`,
`YYYY-MM-DD`, som sorteras på samma sätt.

## `ctx.check` – första raden, varje gång

Varje operations första rad är en behörighetskontroll:

```ts
assertAllowed(await ctx.check('workorder:create'));
```

Inte "oftast". Skälet att göra den villkorslös är att alternativet är en bedömning i varje
hanterare, och det är ur bedömningar som den saknade kontrollen kommer ett halvår senare.

Regeln är inte längre bara en konvention. Båda scope-värdarna räknar varje anrops kontroller. En
kontroll räknas var den än gjordes: i en hjälpfunktion, fångad efter ett nekande, inne i
`ctx.atomic`, eller inne i ett verb i kärnan som kontrollerar anroparen igen. En operation som
deklarerar en behörighet och inte gjorde någon kontroll skriver en `warn`-rad i produktion. I
varje testkörning i node kastar samma operation ett fel och rullas tillbaka. En operation som
avsiktligt inte kontrollerar något måste säga det i sin deklaration,
`narrows: { reason, checks: [], unchecked: true }`, där en granskare läser det.

Genomgångar i portalstil – "vilka av de här får den här personen se?" – använder den form som
gäller en entitet, `ctx.check(perm, entityRef)`, per rad. Kapitel 6 visar hur de besvaras utan
ett nätverksanrop.

En nekad kontroll kastar `PermissionDenied`, transaktionen rullas tillbaka, och nekandet skrivs
sedan **utanför** den transaktionen så att det finns kvar. Du får en sökbar post om vad som
nekades, till vem, i vilken operation och under vilken personifieringssession – och det är den
datan du vill ha när en kund säger "det står att jag inte får" och du behöver veta vilken
behörighetsnyckel du ska titta på.

## `ctx.emit` – och kuvertet du inte styr

En ändring skickar en händelse. Kärnan stämplar kuvertet: id, tidpunkt, tenant, scope, aktör,
auktoriseringskedja, personifiering, den operation som skickade händelsen och den driftsatta
versionen. Modulen står för typen, entiteten, PII-klassen och nyttolasten – och nyttolasten
valideras.

Du kan inte undertrycka stämpeln, förfalska en aktör eller skicka för ett annat scopes räkning,
eftersom `emit` ligger under API-ytan och inte bredvid den. Det är det som gör
händelseströmmen till en granskningslogg *genom konstruktionen* i stället för genom disciplin.

Två regler om nyttolaster är viktiga nog att nämna här, och kapitel 5 förklarar dem:

- **Händelser är fylliga.** Nyttolasten bär allt som en konsument behöver, så konsumenten tar en
  ögonblicksbild i stället för att göra en join. En konsument som måste läsa tillbaka över en
  modulgräns för att förstå en händelse har fått en händelse som skickades för tunn.
- **PII-klassning är obligatorisk.** Inget standardvärde – den deklareras. Det är det som gör
  radering till en fråga i stället för en granskning.

## `ctx.atomic` – det enda sättet att fånga ett fel från en publicerad modul

Det här är en verklig fälla, och det finns en mekanism bakom den.

Ett anrop till en publicerad modul som sätts samman inne i din transaktion har **ingen egen
gräns**. En bar `catch` runt det lämnar dig därför med dess halvskrivna rader – just de rader
som dess invarianter skyddade – och committar dem sedan:

```ts
// WRONG — boundary-lint R7 rejects this
try {
  await completeWorkOrder(ctx, { orderId, billable });
} catch {
  // the engine's half-written rows are still here, and will commit
}
```

Den korrekta formen ger anropet till den publicerade modulen en gräns:

```ts
try {
  await ctx.atomic(() => completeWorkOrder(ctx, { orderId, billable }));
} catch {
  // the engine's rows, events, links, grants and platform intents are all gone;
  // your own writes survive, and it still commits once
}
```

En `atomic` som lyckades är fortfarande **preliminär** – om operationen senare kastar ett fel
försvinner dess skrivningar med allt annat. Deltransaktioner kan nästlas men får inte flätas
samman; att starta två samtidigt kastar ett fel.

Utanför `ctx.atomic` är det förbjudet att fånga ett fel från en publicerad modul, och **R7 nekar
det utan någon nödutgång** – till skillnad från R5, R6 och R8, som alla har granskningsbara
block `boundary-lint-allow`. Det finns inget legitimt skäl att svälja ett fel från en publicerad
modul utan skydd. `try`/`finally` utan `catch` går bra, och det gör också en catch som alltid
kastar vidare: operationen misslyckas ändå och hela transaktionen rullas ändå tillbaka.

## Det som inte finns här: nätverket

Det finns ingen `fetch` i modulkod. Ingen alls. Boundary-lint-regeln R3 nekar den, liksom varje
import av en HTTP-klient.

Effekter på omvärlden är någon annans jobb. Det finns tre mekanismer, och alla tre har samma
form: **modulen skriver en varaktig rad i sin egen transaktion, och något utanför transaktionen
agerar på den efteråt.**

- **En utförare** är en hanterare som *värden* registrerar för en händelsetyp. Den körs efter
  commit, utanför scopet, med plattformens befogenheter (`HostAdmin`) i stället för en `ctx`.
  Det är formen för effekter som inte stannar i scopet, som att skriva tillstånd i katalogen
  för hela tenanten, eftersom en modul inte kan skriva till en annan databas inne i sin egen
  transaktion utan att lämna en föräldralös rad efter en rollback.
- **En koppling** är en moduls nätverksdel: en utförare som får en anslutning per anrop, med
  sina nycklar och behörigheten att anropa en leverantör, och inget mer. Integrationer för
  signering, bokföring och planering är kopplingar. En kopplings nätverksdel är värdkod, aldrig
  modulkod.
- **Ett plattformsuppdrag** (`ctx.requestPlatform`) är hur en app utan egna befogenheter ber om
  en privilegierad åtgärd som den inte själv får utföra. Uppdraget är en varaktig rad som skrivs
  atomärt med din operation. Plattformen hämtar och utför det senare, och
  `ctx.platformRequests()` läser tillbaka vad som hände, även ett misslyckande, så att en skärm
  kan säga "det här gick inte iväg" i stället för att visa något som bara ser ut att ha gjort
  det.

Alla tre är kapitel 5.

## Vad en `await` håller fast

Hanterare är `async`, så en rimlig fråga är vad som händer medan en väntar. Blockerar en
långsam operation andra anrop till sitt scope, eller till varje scope?

**Bara sitt eget scope.** Kön i kapitel 2 ger varje scope en tur i taget, och turen varar från
det att operationen startar tills dess arbete efter commit är klart. I Durable Objects ingår
det att tömma konsumenterna i scopet i arbetet efter commit (kapitel 5). En operation som tar
två sekunder, eller en konsument som tar två sekunder, fördröjer alltså *nästa operation på det
scopet* med två sekunder.

Allt annat fortsätter att köra:

- **Andra scopes** är andra Durable Objects, eller andra aktörer i den lokala adaptern, var och
  en med sin egen kö. Ett långsamt scope kostar ingen annan något.
- **Appens worker serialiseras inte.** Anrop till den körs samtidigt. Bara hoppet in i ett
  scope väntar på sin tur.
- **Utförare och kopplingar körs i Durable Objects hos samordnaren**, efter att scopets tur är
  slut. En långsam leverantör fördröjer det HTTP-svaret och håller inte fast något scopes kö.
  (I den lokala SQLite-adaptern körs de i dag inne i scopets tur. Det är en verklig skillnad
  mellan de två värdarna, och den märks bara med en långsam koppling.)

I praktiken har en hanterare nästan inget långsamt att vänta på, och det är förbudet mot
nätverket som fungerar som det var tänkt. `ctx.check`, `ctx.entitlement` och `ctx.canAssign`
läser projektioner i scopet (kapitel 6). `sealToConnection` är lokal Web Crypto. Ingenting på
`ctx` korsar ett nätverk på den normala vägen, så kön töms snabbt *eftersom* modulkod inte kan
nå något långsamt. Ingenting i kärnan avbryter heller en operation på tid. Plattformens egna
gränser är det enda taket.

### När arbetet verkligen tar tid

Visst arbete är långsamt till sin natur: att anropa en språkmodell, rendera ett dokument,
vänta på en leverantör. Mönstret är att **hålla den långsamma delen utanför operationen och
omge den med operationer**:

```ts
// in the app's worker (harness code, not module code)
const context = await stub.invoke('desk/prepare-answer', { conversationId });  // fast: read + record intent
const answer  = await models.answer(context);                                  // slow: no scope turn held
await stub.invoke('desk/record-answer', { conversationId, answer });           // fast: write + meter + emit
```

Modellanropet håller ingen transaktion och ingen tur i kön. Varje operation runt det är kort,
kontrollerar sin egen behörighet och committar för sig. Referensappen för kundsupport svarar
på frågor exakt så, med hela kedjan överlämnad till `waitUntil` så att användarens anrop
returnerar först. Om arbetet måste överleva att isolatet försvinner, låt den första
operationen registrera att det väntar, så att ett svep eller nästa anrop kan hitta
oavslutat arbete.

Det andra alternativet är att göra den långsamma delen till en effekt: skicka en händelse och
låt en koppling göra jobbet med nya försök (kapitel 5). Välj utifrån en fråga: behöver appen
resultatet *inne i* sin egen logik (omge det), eller är resultatet en sidoeffekt i någon annans
system (skicka det)?

### Arbete för tungt för en worker: ett jobb, och en container

Visst arbete får inte plats i en worker alls: en timme med `ffmpeg`, eller att läsa ett flöde
på vilken adress någon än klistrade in och ladda ner ljud var det än ligger. Det är ett
**jobb**. En modul deklarerar sina jobb i sin registrering, vart och ett med en
definitionsversion, den behörighetsnyckel som startar det och ett schema för nyttolasten, och
en operation startar en körning inne i sin egen transaktion:

```ts
await ctx.jobs.start('encode-episode', { instance: episodeId, payload: { episodeId } });
```

Anropet kontrolleras för anroparen mot den deklarerade nyckeln, så det räknas som en av
operationens kontroller, och nyttolasten tolkas med det deklarerade schemat. En körning går
sedan vidare i **omgångar**, utanför alla anrop, under ett lån, med en stegjournal och ett
begränsat antal försök (kapitel 11 säger vad som driver dem). Skrivningen som avslutar en
körning skriver också en händelse `job.run-ended` från kärnan, i samma transaktion, exakt en
gång.

Ett jobb kan säga var dess omgångar körs. Ett som placeras i en container deklareras i paketet:

```json
"substrat": { "jobs": { "encode-episode": {
  "placement": "container", "runtime": "node24-ffmpeg", "instance": "standard-1",
  "passDeadline": "PT1H", "entry": "jobs/encode-episode.ts", "publicRead": true
} } }
```

Ingångens standardexport är `containerPass(handler)` från
`@substrat-run/kernel/container-pass`. `substrat push` paketerar varje omgång i utgåvan, och
plattformen kör den i en container som den tillhandahåller inne i appens egen driftsättning,
på en fastlåst körmiljö, utan eget nätverk. Omgången når sin körning, sina steg och sina filer
genom en enda dörr in i appens eget scope, och en omgång som passerar sin tidsgräns misslyckas.
En app som behöver tungt arbete driftsätter alltså ingen följetjänst och kopierar ingen adress
eller delad hemlighet någonstans. Alternativet som detta ersätter misslyckades tyst i
praktiken: en tjänst som driftsattes en gång och sedan inte, en app vars alla jobb stannade i
`requested`, och ingenting i någon grind som kunde se att tjänsten den berodde på inte fanns.

Ett jobb kör högst `maxConcurrent` av sina omgångar samtidigt i ett scope, fem om det inte anger
något och högst 50. En omgång utan ledig plats väntar en minut utan att förbruka något försök, så
en import som startar 500 körningar håller fem containrar åt gången, inte 500. Nycklarna ett jobb
deklarerar sätts på scopet innan dess omgångar körs, så en installation som fick jobbet vid en
befordran nekar inte sin första omgång.

Ett jobb kan ange jobbet som fortsätter det: `then: 'encode'` på `download` startar en körning av
`encode` för samma instans när en körning av `download` slutar klar, med dess resultat som
innehåll, i samma skrivning som avslutade den. Ingen av körningarna går förlorad i en krasch
mellan dem, och nästa startar en gång. Ett resultat som nästa jobbs innehåll inte godtar får den
körningen att misslyckas i sin post, där det syns, och lämnar körningen före den klar. Nästa jobb
hör till samma modul, inget av dem får vara en process, och en kedja som kommer tillbaka till sig
själv nekas vid registreringen.

`publicRead` är den enda vägen ut ur den containern: en `GET` eller `HEAD`, utan innehåll och
utan inloggningsuppgifter, till en publik värd med namn, där varje steg i en omdirigering
bedöms för sig, med tak för storlek och tid, och registrerat per värd. Två delar runt det är
byggda och avstängda: en post för varje omgång med dess tid och utgående trafik, som ett pris
skulle räknas fram ur, och samma publika läsning för en apps egen worker. Inget pris tas ut för
en omgång än.

Ett deklarerat jobb kan också vara en **process**, en skrivning som väntar: en som deklareras
med `process` registrerar vem som startade den, kör varje steg som den personen med
startnyckeln kontrollerad igen före varje steg, och kan hålla fast den entitet som den gäller
så att skrivningar som krockar nekas medan den väntar. Den första är assistentens godkända
verktygsanrop (kapitel 7). Nästa steg, som en tidsgräns för en process som inte håller något
och en kontroll av entiteten när en process fortsätter, ligger bakom en brytare som är
avstängd.

## Mer beteende kommer från deklarationen

En växande del av en operation behöver inte längre en handskriven hanterare. En komplett
deklaration för att skapa kan säga `derive: 'create'`: värden kontrollerar den deklarerade
behörigheten, fyller kolumnerna från indata, standardvärden, ett nyskapat id och deklarerade
stämplar, länkar den nya entiteten till dess förälder och skickar händelsen. Om det generiska
beteendet är fel för operationen anger `authored` varför. Modellen härleder också operationer
för att arkivera, ta ur arkivet, lägga i papperskorgen, återställa och lista papperskorgen.
[The model reference](/concepts/model) (på engelska) anger exakt vilka former som kan härledas;
det här är inget löfte om att godtycklig affärslogik ska kunna härledas.

**Stämplar** namnger kolumner som `createdAt`, `createdBy`, `updatedAt` och `updatedBy`.
Uppdateringsparet upprätthålls på varje rad som ett anrop skickar händelser om, inne i det
anropets transaktion, även för konsumenter och importer. En hanterare som skickar en ändring men
lämnar de deklarerade uppdateringsstämplarna fel rullas tillbaka. Deklarationen blir en
invariant.

### Arkiv och papperskorg tillhör kärnan

En entitet väljer att vara med genom separata behörighetsnycklar för arkiv och papperskorg. Att
arkivera tar bort den från aktiva vyer men låter den förbli läsbar. Att lägga den i
papperskorgen lägger den där, och värden nekar vanliga operationer som adresserar entiteten
innan deras hanterare körs. Behörigheten kontrolleras först, så nekandet avslöjar inte en post i
papperskorgen för någon som saknar åtkomst.

Att återställa en arkiverad post från papperskorgen ger tillbaka den **arkiverad**. Kärnan äger
tillståndskolumnerna och nekar modulens direkta skrivningar till dem. Dess sammansatta läsningar
visar aktiva rader som standard; egen SQL behöver fortfarande välja den vy som avses. Kärnans
tillståndsbyten bevarar entitetens version, så en sparad ETag överlever en resa till
papperskorgen och tillbaka.

Att tömma är något annat än att lägga i papperskorgen. En deklarerad horisont för hur länge
saker sparas härleder en begränsad schemaläggning, med en entitet per transaktion och gränsen
kontrollerad igen inne i den. `purgeEarly: false` håller också manuella tömningsoperationer till
den horisonten. Se [archive and trash](/concepts/archive-and-trash) (på engelska) för
tillståndsmodellen. Det här är entitetstillstånd inne i ett levande scope; att arkivera hela
scopet är livscykeln från kapitel 2.

### Bilagor: strömmade, sökbara och utdelade med länk

En fil förflyttas nu som en **ström**, åt båda hållen. En koppling som tar emot en leverantörs
fil, en uppladdning och en fil som lämnas ut till en signeringsleverantör passerar alla en ström
med känd storlek i stället för en buffert, så minnet hålls begränsat oavsett filens storlek.
Tiden begränsas inte på samma sätt: en överföring körs under sin anslutnings tidsgräns, så en
fil som inte hinner klart inom den landar inte alls. Längden deklareras före första byten och
upprätthålls medan byten passerar, och hashen och storleken på posten kommer från det som
faktiskt skrevs.

Två sorters länkar låter en fil komma fram där en session inte kan. **En uppladdningslänk** låter
en anropare utan session, som en AI-agents skal eller en `curl`, lägga en fil på en entitet, en
gång. Entitetens skrivbehörighet kontrolleras när länken skapas, för anroparen, och igen när den
löses in, för den som skapade den. **En nedladdningslänk** läser en fil, som den som skapade
den, tills den går ut. Den frågar efter filens läsbehörighet vid varje läsning, så att förlora
nyckeln avslutar varje länk som den principalen har skapat. Bara varje hemlighets SHA-256
sparas, och en kopia av scopet börjar utan länkar, så en förhandsversion respekterar aldrig
produktionens. En entitet väljer uppladdningslänkar per mål, och valet syns i `PERMISSIONS.md`,
där en utvidgning granskas.

Text i bilagor extraheras av ett jobb i bakgrunden och indexeras inne i scopet. En uppladdning
kan lyckas medan extraheringen väntar, inte stöds eller misslyckades. Värden tillhandahåller
tolkar från `@substrat-run/attachment-extractors`, nu även för PDF; en värd utan tolkar
registrerar att formatet inte stöds i stället för att låtsas ha indexerat filen. Kärnan
begränsar indata, tid och utdata, och tolkarna begränsar dessutom minnesanvändningen.

Sökningen kontrollerar åtkomst **före** matchning och begränsning av resultaten. Den returnerar
varken utdrag eller relevanspoäng som skulle kunna avslöja dolda dokument. Extraherad text
hålls utanför dumpar och ögonblicksbilder och byggs upp igen från tillgängliga bilagor efter en
återställning. [Attachments](/concepts/attachments) (på engelska) beskriver uppsättningen och
resultatets tillstånd.

Levande läsningar är den andra halvan av en skärm som svarar snabbt. En deklarerad prenumeration
skickar behörighetskontrollerade signaler om att något blivit inaktuellt: "något du får läsa har
ändrats". Klienten läser då om genom en vanlig operation. Meddelandet bär ingen ersättning för
API-svaret, och kontrollen körs för varje meddelande. Där levande läsningar inte finns, bland
annat i utvecklingsvärden för Node, faller klienten tillbaka på att fråga regelbundet. Se
[reads](/concepts/reads) (på engelska) för prenumerationer och paginering.

Paginerade läsningar följer sin deklarerade sortering och ordning. En markör hör till sin
genomgång; att ändra ordningen eller sorteringen kräver att man börjar om. För läsningar som
filtrerar rader förseglas fortsättningstoken, så att en anropare inte kan se positionen för en
dold rad. Behandla markörer som opaka token, aldrig som ett id som din klient kan bygga själv.

## Tolka, lita inte – och det är värden som tolkar

Operationers indata går genom Zod-scheman vid gränsen, och **det är värden som tillämpar dem**.

En modul binder sina hanterare med `operationsFor(ops)(…)`, som ger värden de deklarerade
schemana tillsammans med dem, och varje anrop tolkas före grindarna och före hanteraren, på
varje väg in – HTTP, test, startdata, schemaläggning. Hanterare tolkar inte för hand.

Skillnaden är inte en stilfråga. Om tolkningen vore hanterarens jobb vore en deklarerad indata
som ingen validerade ett vanligt förbiseende. Eftersom den är värdens jobb är det inte möjligt.

Deklarationen bedöms också innan något körs. `defineOperations` vägrar, när modulen laddas,
former som har visat sig vara fel i praktiken, och den rapporterar alla problem på en gång i
stället för bara det första. Två av dem är värda att kunna utantill:

- **En operation som avgränsas till en entitet kan inte ta sitt id två gånger.** En operation
  vars behörighet är `{ entity, idFrom }` får inte också ta ett andra fält som stavar samma id,
  som `dealId` bredvid `deal_id`. En härledd listläsning kontrollerade den förälder som ett fält
  namngav och filtrerade sedan på det andra, så `GET /deals/D2/history?deal_id=D1` kontrollerade
  åtkomsten till `D2` och returnerade historiken för `D1`. Plattformen håller nu en härledd lista
  inne i den förälder som den kontrollerade, vad indatan än säger, och vägrar dessutom formen.
  Ett andra id under ett annat namn, som en sammanslagnings `targetDealId`, laddas fortfarande,
  och det är fortfarande hanterarens sak att kontrollera det.
- **En `join` eller `sign-up` får inte ta en `email`**, som ovan.

## Varför allt detta är värt besväret

Varje regel i kapitlet stänger ett visst fel som annars är tyst:

| Regel | Felet den stänger |
|---|---|
| bara `ctx.sql` | att läsa en annan tenant |
| bundna parametrar, `ctx.page` för dynamiska läsningar | injektion, och filter som ingen deklarerade |
| ingen `cloudflare:workers` | en import, varje hemlighet och varje scope |
| inga skrivningar i ryggraden | ett förfalskat granskningsspår |
| bara `ctx.now()` | rader som är oense om när; tidslogik som inte går att testa |
| normaliserad ISO-text | tidsstämplar som jämförs fel |
| inget nätverk i hanterare | en långsam leverantör som håller fast ett scopes kö |
| kontroll först, alltid | grinden som aldrig skrevs |
| kuvert som kärnan stämplar | en händelse som ljuger om vem som gjorde det |
| `ctx.atomic` för att fånga fel | att committa en publicerad moduls halvfärdiga tillstånd |
| indata tolkas av värden | ett deklarerat schema som ingen tillämpade |
| `ctx.verifiedEmail`, ingen `email` i en join | en person som gör anspråk på en adress de skrev in |
| `inList`, `csvTable` | en lista som växer ur en sats; en cell som körs som en formel |
| en räknad `ctx.check` | en operation som deklarerar en nyckel och aldrig frågar |
| `ctx.storeProof` före ett anrop till ett lager | ett lager som nås utan att någon behörighet efterfrågas |

Ingen av dem upprätthålls genom att be snällt. De flesta lintas, flera är mekanismer i
körmiljön, och de som bara är konventioner anges som sådana i [Agent rules](/guide/agent-rules)
(på engelska) i stället för att få se upprätthållna ut.

---

**Nästa:** [En händelses liv →](/sv/bok/05-one-event)
