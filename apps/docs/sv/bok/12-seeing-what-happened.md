---
description: "Stickprov på routertrafik, anropsrader stämplade med tenant, anrops-id:t på varje svar, spår som du väljer till, och händelseryggraden läst genom historik, orsak och effekter."
---

# 12. Att se vad som hände

Förra kapitlet slutade med rapporter som bakgrundsarbete returnerar för att något ska kunna läsa
dem. Det här kapitlet handlar om läsningen. Det går igenom vad plattformen registrerar om en app
som körs, var varje post bor, och vilken fråga var och en kan besvara.

Det finns fyra instrument, med fyra olika upplösningar, och det vanligaste misstaget är att ställa
en fråga till ett av dem som bara ett annat kan besvara:

| Instrument | Upplösning | Exakt eller stickprov | Besvarar |
|---|---|---|---|
| **Trafik** | en datapunkt per anrop, i routern | stickprov | hur mycket, hur snabbt, hur många fel |
| **Anropsloggar** | en rad per anrop, skriven av appen | exakt så länge den sparas | vad det här anropet gjorde, och vad det skrev ut |
| **Spår** | spann som körmiljön producerar | stickprov, valfritt | vart den utgående tiden tog vägen |
| **Ryggraden** | en rad per ändring, per leverans, per nekande | exakt; hur länge den sparas beror på posten | vad som hände med datan, vem som gjorde det, och vad det satte igång |

De tre första beskriver *körning*, bakgrundsarbete inräknat. Det fjärde handlar om *mening*, och det
är det som inte kan återskapas från något annat.

## Trafik: routern räknar

Varje anrop passerar routern (kapitel 3), så det är där det räknas. När dispatchen har returnerat,
i ett `finally` så att fel också räknas, skriver routern en datapunkt i Analytics Engine:

```
index:   [tenantId]
blobs:   [verticalSlug, scopeId, surface, statusClass, rayId,
          operation, problemCode, principalKind, level,
          entityTypes, route, processStates]
doubles: [durationMs, status, responseBytes, responseSize]
```

Routern känner själv till tenanten, scopet, ytan och statusen. Vilken operation som kördes, hur den
misslyckades, vem den kördes som, vilka entitetstyper den rörde, vilken deklarerad rutt som svarade
och vilka livscykelflyttar den gjorde är kända bara inuti appen, så plattformens ingång lämnar
tillbaka dem i ett svarshuvud, som routern skriver in i datapunkten och tar bort innan svaret går
vidare. Histogrammet Requests och dess facettantal läses från de här fälten. Rutten är appens
deklarerade rutt, aldrig den råa sökvägen, så id:n i en sökväg kan inte få en facett att explodera.

De två sista talen är svarets storlek, när routern kunde avgöra den utan att läsa kroppen: en
`Content-Length`, spannet i ett intervallsvars `Content-Range`, eller 0 för ett svar utan kropp. En
kropp utan någon längd som den kan läsa räknas som okänd, bredvid de kända byten, i stället för att
mätas genom att varje byte passerar en räknare. En datapunkt som skrevs innan storleken mättes bär
ingetdera, och läses som oregistrerad snarare än som noll byte.

Indexet är tenanten, så varje läsning av den här datamängden är en läsning av en tenant.
Dashboardens diagram är en stickprovsviktad `sum(_sample_interval)` med viktade kvantiler för
svarstid, körd genom SQL-API:et för Analytics Engine.

**Datan är stickprov.** Den är rätt instrument för "blir den här appen långsammare", och fel
instrument för allt som måste vara exakt, som en faktura (kapitel 14) eller bevis för att ett visst
anrop har skett. Ett antal från stickprov är en uppskattning, och det presenterar sig som en.

## Loggar: appen skriver sin egen rad

Det här är instrumentet med den minst självklara designen, och skälet till den är ett faktum om
plattformen.

Observability i Workers är nycklad på **worker-skriptet**. En apps skript betjänar *varje* tenant
som har installerat den. Och ett spår passerar inte routerns dispatch-hopp in i appen. Så routern
känner till tenanten och kan inte märka appens loggrader med den, och appens loggrader, omärkta,
tillhör ingen särskild. En tenants Observability-sida skulle vara antingen tom eller någon annans.

Så en rad som bär tenanten skrivs inifrån appens skript, och plattformen lägger den där. Vid
uppladdning lägger kontrollplanet till en egen ingångsmodul framför appens. Den modulen sveper in
appens standardexport med `withInvocationLog` från `@substrat-run/vertical-host`, så varje anrop som
skriptets `fetch`-hanterare betjänar stämplas, oavsett om dess författare tänkte på loggning eller
inte. Två sorters skript laddas upp utan omslag: ett vars standardexport inte har någon `fetch` att
svepa in, och ett byggt på en äldre kärna som skriver raden själv (se nedan). En app kan också
montera samma sak som mellanprogram, först i sin app, och den genererade mallen gör det:

```ts
app.use('*', invocationLog({ routerSecret: (env) => env.ROUTER_SECRET }));
```

Att göra båda är säkert. Mellanprogrammet hittar plattformens stämpel på anropet och kliver åt
sidan, så anropet blir fortfarande högst en rad, och det som operationsrutten får veta om anropet
hamnar på den raden.

Stämpeln är intern: ett id och en post för anropet. Det som når Workers Logs är en JSON-rad för
varje anrop vars routerintyg **verifieras**. Ett anrop utan intyg, eller med ett som inte
verifieras, skriver ingenting (mer om det nedan). Raden skrivs i ett `finally`, och en rad som inte
kan skrivas släpps i stället för att kasta, så loggning kan aldrig få anropet att misslyckas:

```
substrat: 'invocation'
tenantId, scopeId, vertical, surface
method, path          // the path only; the query string is dropped, so no OIDC code is logged
invocationId          // the request id: a ULID, also on the response header
status, threw, durationMs
level                 // error (5xx or a crash), warn (refused), info
operation, problemCode, principalKind
eventCount, eventTypes, entities   // what the operation itself emitted
logLines              // how many ctx.log lines it wrote
entityTypes, transitions, processStates   // what it touched, and the lifecycle moves it made
versionId             // the pushed version that served it
traceId               // the trace the request belongs to, across apps (below)
```

Det gör raden till en post om anropet såväl som dess bevis på tenant, och dashboardens vy Requests
räknar och filtrerar den över hela fönstret.

Arbete som aldrig kommer in som ett anrop skriver samma rad från scope-värden, med ett fält till,
`kind`. En konsuments leverans är `consumer`, med händelsetypen, försöket och hur det slutade:
levererad, försöker igen, obeställbar, eller hållen overksam på en kopia av scopet. En körning av en
schemaläggning är `schedule`, med hur sent den startade. Ett anrops rad har ingen `kind` alls, så
varje äldre rad läses fortfarande som det den var. Raden behåller ett fels felkod och ingenting av
dess text, eftersom ett felmeddelande kan citera händelsen som det misslyckades på. Den här delen
levereras inuti appens egen adapter, så en app skriver den när den uppgraderar och pushar igen.

Workers Logs indexerar JSON-fält, så `tenantId` blir ett filter. Att läsa en tenants loggar tar två
faser. Den första hittar den tenantens anropsrader. Den andra använder Cloudflares egen
`$metadata.requestId` per anrop för att hämta varje annan rad som samma anrop skrev ut, inklusive en
stackspårning från kod som aldrig har hört talas om tenanter.

Tre detaljer kommer av att ha gjort fel en gång:

- **Tenanten kommer från `readRoutedNode`, aldrig från ett huvud som läses direkt.** En förfalskad
  stämpel skulle lägga text som förfalskaren valt på en annan tenants dashboard. Så `routerSecret`
  krävs: utan den misslyckas varje intyg med verifieringen och **ingenting skrivs**. Utifrån ser det
  likadant ut som ingen trafik, vilket är varför en ensam `invocationLog()` nekas.
- **När du monterar det måste det vara den första registreringen.** Hono sätter samman hanterare i
  registreringsordning, så en montering under några rutter loggar en del av ytan och är tyst för
  resten, vilket läses som "ingen trafik på de rutterna". `lint:invocation-log` kontrollerar
  *ordningen*, inte bara att monteringen finns. Den genererade mallen levereras med monteringen på
  plats.
- **Det verkar inte bakåt.** Ett anrop som redan har betjänats stämplades aldrig, så det finns
  ingenting att fylla på i efterhand. En äldre *version* laddas dock upp igen genom samma ingång när
  den lyfts eller backas tillbaka till, så från och med då skriver den också rader.
- **Ett paket vars äldre kärna skriver raden själv lämnas i fred.** Den kärnan är äldre än den
  delade stämpeln och skulle inte kliva åt sidan, så att svepa in den skulle logga varje anrop två
  gånger. En push på en aktuell kärna flyttar över den.

Inuti en operation skriver du dina egna rader med `ctx.log` i stället för `console.log`:

```ts
ctx.log.warn('reply to {ticketId} bounced: {reason}', { ticketId, reason });
```

Värden stämplar den raden med samma tenant, scope, operation och anrops-id, och med mallen som den
skrevs från. Varje rad från det anropsstället delar mallen oavsett vilka värdena var. De två fakta
är vad en loggläsning behöver för att hitta en rads tenant utan att korrelera den, för att filtrera
den efter operation som ett anrop, och för att gruppera rader i mönster exakt i stället för genom
att gissa vilka fritextrader som liknar varandra. Vyn Logs räknar de här raderna tillsammans med
anropsrader i sina facetter Level, Operation och Who, och ett anrops radantal säger vilket anrop
som var pratigt utan att man öppnar det.

## Ett id, utlämnat

Allt ovan hölls ihop av ett id som plattformen skapade och behöll för sig själv. Nu lämnar den ut
det. Varje svar som ett routat anrop får bär `x-substrat-request-id`, och varje problemdokument bär
samma värde som `requestId`. Ingenting nytt skapades: det är det `invocationId` som raden redan bar,
id:t på varje händelse som anropet skickade, på varje `ctx.log`-rad, på dess leveranser och de
nekanden som dess operation gav upphov till, och på varje utgående anrop som det gjorde. En
operation läser det som `ctx.requestId` (kapitel 4). Id:t stannar inuti en app. Ett peer-anrop in i
en annan app (kapitel 8) är ett anrop där med ett eget id, och dess rad registrerar anroparens id som
`parentInvocationId` och anroparens scope bredvid det. Så att söka på ett id hittar vad ett anrop
gjorde i sin egen app; att följa ett anrop in i en annan app innebär att följa den föräldralänken.

Det gör "det misslyckades, här är en skärmbild" till en uppslagning. Dashboarden hittar ett anrop
efter id, visar de anrop som hänger ihop med det, och sätter id:t på ett fel så att personen som
rapporterar det har något att citera. CLI:t skriver ut ett misslyckat anrops anrops-id mot
kontrollplanet som sin sista rad. Utgående anrop syns på anropets tidslinje med värd, sökväg, status
och tidsåtgång, och hoppet för utgående trafik markerar ett eget nekande, så att "anropet lämnade
aldrig" och "anropet misslyckades" slutar se likadana ut. Huvudet är ogenomskinligt, en ULID och
ingenting annat, utan tenant eller scope i sig.

### Ett spår, över varje hopp

Anrops-id:t stannar vid appens kant. Ett **spår-id** gör det inte. Varje anrop bär en standardiserad
`traceparent`: routern fortsätter en välformad under ett eget spann och startar en ny för allt som
är felformat. Dess spår-id skrivs på routerns rad, appens rad, och raden för varje peer-anrop,
lageranrop och kopplingsanrop som anropet gör, och ett meddelande som leveransmäklaren håller
behåller spåret som det committades under. Det är ett korrelations-id och ingenting mer: det är inte
signerat, ingenting avgörs utifrån det, och inget anrop till en tredje part bär det.

**Follow its trace**, i Logs, besvarar ett spårs hopp inom en tenant, läst från där vart och ett
registreras: routerns och apparnas rader, händelserna i sjön som de raderna namnger (och händelserna
som de orsakade, några länkar längre), och mäklarens leveranspunkter. Varje källa säger om den
lästes, ett hopp som borde finnas men inte har kommit listas, och ett spår som är äldre än loggarnas
lagringstid säger *expired* i stället för att se tomt ut. En lucka namnges: ett kopplingsanrop som
görs från ett plattformsuppdrag är ännu inte kopplat till anropet som gav upphov till det.

### Vyn Logs, som den är byggd

Dashboardens sida Logs läser de raderna i två lägen. **Requests** ritar ett histogram som du kan
markera för att zooma, med varje version som gick live i fönstret ritad som en streckad linje, och
facetter bredvid flödet:

| Facett | Vad den filtrerar |
|---|---|
| Level, Operation, Who | anropsrader och `ctx.log`-rader räknade tillsammans |
| Path | den deklarerade rutt som svarade |
| Entity | de entitetstyper som ett anrop rörde |
| Process state | de livscykelflyttar det gjorde, som `ticket: open → resolved` |
| Problem code | visas som "None in this window" i stället för att försvinna |

Fritext matchar anrops-id:t på båda nivåerna. En öppnad rad länkar varje post som anropet rörde
till den postens egen historik, så ett anrop och raderna det ändrade ligger ett klick ifrån
varandra.

Livscykelflyttarna kommer från `assertTransition`. Med operationens kontext noterar den varje
tillåten flytt, och värden rapporterar högst åtta entiteter per anrop efter commit, var och en från
det första tillstånd den lämnade till det sista den nådde. Läs `null` som **inte registrerat**, inte
"flyttade ingenting": en modul som inte skickar med sin kontext går inte att skilja från en som inte
flyttade något. De publicerade modulerna för arbetsordrar och bokning skickar med sin, så en app som
sätter samman dem får flyttarna gratis.

**Lokalt registrerar `substrat dev` samma form.** Det kör projektets eget dev-skript, skriver ut en
kompakt rad per avslutat anrop (id, operation, principal, utfall, problemkod, behörighetsbeslut),
och behåller de 256 nyaste som filer under `.data/substrat-traces/`. Parametervärden i SQL och
kroppar i anrop och svar sparas med avsikt inte.

## Spår: valfria, och snävare än ordet antyder

Automatisk spårning ställs in per push, från en stickprovsfrekvens som kontrollplanet håller. I
testmiljön spåras allt. I produktion spåras en app bara när dess ägare sätter en frekvens för den,
vilket är en inställning per app. Plattformen mäter varje apps logg- och spårvolym per installation,
vilket är det som gör det till ett val med en känd kostnad (kapitel 14). Ingenting i plattformen
skickar ett spann per operation, behörighetskontroll eller anrop till en publicerad modul. Det som
når spårdatan är det som körmiljön genererar på egen hand, främst utgående `fetch` och
ingångshoppet till Durable Object. Plattformen läser det för ett syfte: att jämföra en versions
*observerade* utgående trafik med dess *deklarerade* tillåtelselista (kapitel 10).

Ett vattenfall per operation är designat men inte byggt. Det är en del av varför nästa avsnitt
spelar roll.

## Ryggraden, läst som ett instrument

Kapitel 5 beskrev utkorgen som granskningsloggen. Den är också den bästa observerbarhetsdata som
plattformen har. Varje rad är exakt, typad, stämplad av kärnan och sparad. Kärnan levererar
**sanktionerade läsningar** över den, och dashboarden lägger var och en bakom en knapp, så ingen
behöver skriva SQL mot ryggraden för att använda den.

**Historik.** `readHistory` returnerar en entitets händelser, nyaste först, med de fält som en
handskriven `SELECT` skulle läsa fel: auktoriseringskedjan, personifieringsstämpeln, operationen,
den driftsatta versionen. I dashboarden visar den här tidslinjen när man öppnar en post under en
apps flik **Data**.

**Why?** Varje händelse som skickas medan en leverans pågår registrerar `causedBy`, id:t för den
händelse vars konsument skickade den. `walkEventCause` följer den länken bakåt. Den säger hur
vandringen slutade (komplett, avbruten, djupgräns eller en saknad länk), så att en kort kedja aldrig
tas för en komplett.

**What did it do?** `walkEventEffects` går framåt. Den bygger ett träd från leveransjournalen: vilka
konsumenter en händelse nådde, om var och en hanterade den, försöker igen eller gav upp, och hur
många försök det tog. Det är här som `_substrat_deliveries` dyker upp i dashboarden. Det är inte en
rå tabell över leveranser utan leveransraderna som hänger på händelsen som orsakade dem.

**Same call.** Det här kopplar en dataändring till ett anrop. Appvärden skapar det `invocationId`
som loggraden bär, skickar in det i `invoke`, och kärnan stämplar det på varje händelse som anropet
skickar, inklusive händelser som konsumenter skickar i anropets svans efter commit.
`readInvocation` returnerar allt som ett anrop gjorde. Samma id finns på loggraden och på svaret, så
en posts anrop och anropet som gjorde det ligger en sökning ifrån varandra.

Den kopplingen har gränser, och de är exakta:

- Den finns bara för operationer som nås över appvärdens HTTP-rutt för operationer. Startdata,
  interna anrop och händelser från innan kolumnen fanns bär `null`.
- Routerns datapunkt bär Cloudflares `rayId`, inte `invocationId`, så trafik kopplas inte till
  händelser.
- **Leveranser, och nekanden som uppstår inuti en operation, bär det nu**, så de nekandena och en
  konsuments försök kopplas till anropet bakom dem. Nekanden från vägarna för bilagor och fullmakter,
  och rader som skrevs före kolumnen, läses som `null`.

**Facetter.** `facetEvents` är en liten gruppering och räkning över ett scopes utkorg. Den filtrerar
på typ och tidsfönster, grupperar efter typ, aktör, operation, version, entitetstyp, PII-klass, anrop
eller ett fält i nyttolasten, och returnerar antal per hink. Varje hink bär `lastSeen`, tiden för dess
senaste händelse. Det skiljer en väg som **slutade** (den har gamla händelser) från en väg som
**aldrig kördes** (den har inga). Raderade nyttolaster räknas separat i stället för att vikas in i en
hink för "null". En gruppering på nyttolast räknar bara händelser vars PII-klass är `none`;
händelser klassade som personuppgifter hålls inne och räknas i `withheldPersonal`. Klassen gäller
per händelse, inte per fält, så en händelse klassad `none` som ändå bär personuppgifter grupperas
fortfarande. Det här är utforskaren **Events**. Den är inte det enda sättet att läsa utkorgen:
SQL-konsolen och tabellbläddraren ligger bakom samma åtkomst och är med avsikt inte avgränsade på
det här sättet. De läser appens data som de är lagrade, personliga händelsenyttolaster inräknade,
för teamet som äger den, och varje fråga registreras i åtkomstloggen (kapitel 13). Gruppering efter
aktör listar principaler, som är pseudonyma id:n.

**Flöde.** `substrat push` registrerar vad varje modul *deklarerar* att den skickar och konsumerar.
Dashboarden jämför det med vad utkorgen *visar* hända. Utlösare leder till moduler, moduler till
händelsetyper, händelsetyper till omvärlden, och allt som deklarerats men aldrig observerats ritas
streckat. Bredvid det kopplar hälsa per operation ihop skickade händelser med nekandeloggen,
grupperat efter operation. Det är där en roll som saknar en behörighetsnyckel syns innan en
användare rapporterar det.

Nekade livscykelövergångar har också poster. Processkartan kan visa var en övergång stannade och
vilken vakt som nekade den. Granskningen kan ta med behörighetsnekanden bredvid tillåten aktivitet,
med en länk till det nekade anropet. Ett misslyckande att läsa nekanden visas som saknad bevisning,
aldrig som bevis för att allt var tillåtet.

Plattformen kan också ta stickprov på vilka **deklarerade utdatafält** ett svar faktiskt
returnerade: närvarande, null eller frånvarande. Det är avslaget om inte plattformen slår på det.
Det registrerar deklarerade fältnamn snarare än värden, och läsningen aggregerar per operation och
fält. Det hjälper till att skilja ett API-fält som ingen tar emot från ett som bara finns i dess
schema; täckning från stickprov är inget bevis för att ett fält är oanvänt. HTTP och MCP använder
samma observationsyta.

## Frånvaro är också en signal

Allt ovan registrerar saker som hände. Det svåraste felet att se är ett jobb som aldrig kördes,
eftersom det felet inte lämnar någon rad någonstans.

Två mekanismer skapar raden:

- **Förväntningar på färskhet.** Ett manifest kan deklarera
  `freshness: [{ eventType, within: { hours } }]`. Plattformens svep (kapitel 11) kontrollerar var
  och en och registrerar ett utlåtande. "Ingen `invoice.sent` på 26 timmar" blir ett faktum i stället
  för en aning.
- **Svepkörningar.** Varje enhet av svepets arbete registreras, oavsett om det var en
  schemaläggning, en färskhetskontroll eller en avfrågning av en koppling. Panelen Schedules gör de
  posterna till fyra utlåtanden: *On schedule*, *Overdue*, *Never run* och *No sweep data*. De två
  sista är med avsikt olika. Modulkod kan inte förfalska de här raderna: `ctx.requestPlatform` nekar
  den sort som plattformen använder för att skriva dem.

## Findings: från en förekomst till något att lösa

En loggrad besvarar vad som hände en gång. **Observability → Findings** håller reda på problem som
förtjänar uppföljning: återkommande driftfel, brutna invarianter för schemaläggningar och inaktuella
förväntningar på färskhet. De upptäcks när bevisningen skrivs, inte genom en separat periodisk
genomsökning.

Varje fynd har en allvarlighetsgrad, tider för första och senaste observation, hänvisningar till
bevisning och en livscykel. Ett team kan kvittera, lösa eller öppna det igen; ett återkommande
problem kan namnge versionen under vilken det kom tillbaka. Regler för undertryckning har ett
omfång och ett utgångsdatum, och ändringar granskas. Lagringsperioden avslutar tysta fynd som
inaktuella i stället för att radera deras historik. Det här är det användbara nästa steget efter
”loggarna visar att det misslyckades”: vem som har sett problemet, och om det har tagits om hand.

### En modell läser bevisningen, på begäran

Ett fynd har ett reglage för **AI explanation**: några meningar skrivna utifrån fyndets egen
bevisning, som säger på vems sida problemet ligger, appens, plattformens eller en leverantörs.
Processkartan får samma sorts anteckning under sitt diagram. Den intressanta delen är vad som inte
händer. En sidladdning anropar aldrig en modell, och text skrivs bara när någon ber om det. Det som
når modellen är en tillåtelselista med fält (sorter, allvarlighetsgrader, koder, antal,
tidsstämplar, versioner, upp till tre meddelanden), aldrig en rad och aldrig ett id för en tenant,
ett scope, en person eller en post, och meddelandena maskeras först. Varje stycke bär en
**AI**-markering och en ursprungsrad som namnger posterna som den läste, beräknad av dashboarden i
stället för påstådd av modellen.

**Ask**, i dashboardens kommandolager, går längre och förblir skrivskyddad genom sin konstruktion.
Varje deklarerad GET-rutt i dashboarden är ett av dess verktyg, anropat genom ruttens egen
hanterare, som personen som frågar, med ruttens eget indataschema. Eftersom varje hanterare
kontrollerar sin egen behörighet har assistenten exakt den personens åtkomst, och en läsning som
dashboarden lägger till senare blir ett verktyg utan att någon kopplar in det. Bara GET-rutter
erbjuds, och ett test låser listan till dem.

## Var var och en syns

För en kunds administratör, i **dashboarden**:

- **Observability** (en teamsida, filtrerad efter app): *Pulse* för trafik, hälsa och
  schemaläggningar; *Processes* för deklarerat mot observerat flöde; *Logs* för rader, anrop, mönster
  och händelsefacetter; och *Findings* för problem med en livscykel.
- En apps flik **Data**: en posts historik, med *Why?*, *What did it do?* och *Same call* på varje
  händelse.
- En apps **Settings → Integrations**: journalen över plattformsuppdrag, det vill säga vad plattformen
  gjorde med varje uppdrag som appen gav.
- En apps **Overview**: ett statusband, en liten trafikkurva och markeringar för utgåvor i diagrammet.

För Substrats operatörer, i **konsolen**: flottvyerna, plus *Operations → Failures, Issues and
Sweeps*. Fel grupperas i ärenden efter fingeravtryck, så tusen identiska fel syns som en rad med ett
antal.

En egenskap håller över alla. **Varje läsning som når in i ett scope för en tenants räkning lämnar en
rad i åtkomstloggen** som namnger vad som lästes. Att titta på data registreras i sig, och det är där
nästa kapitel börjar.

## Vad det här inte ger dig

- **En bläddrare för rå utkorg eller leveransjournal.** Händelser nås genom facetter och genom
  poster, och leveranser genom händelsen som orsakade dem. Ryggradens tabeller syns under *System* i
  tabellbläddraren, men med dagens tömning finns det ingen lista över obeställbara poster för ett
  helt scope. Att hitta varje konsument som gav upp den här veckan är en fråga som ingen har byggt in
  i en vy. En app vars leveranser körs på mäklaren (kapitel 5) har en: *Data › Dead letter*, per
  mottagare.
- **Exakta antal anrop.** Trafiken är stickprov.
- **Händelsefrågor över flera scopes.** Varje läsning ovan är ett scope. "Över alla fyrtio filialer"
  är fyrtio läsningar, eller så är det sjön.

---

**Nästa:** [Granskningsloggen och sjön →](/sv/bok/13-audit-and-the-lake)
