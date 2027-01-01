# 15. I drift

De fjorton föregående kapitlen handlade om hur systemet fungerar och vad det registrerar. Det här
handlar om hur det beter sig när något är fel, vilket är ett annat ämne.

## Fyra ytor, och tre till

Delarna som gör "en app" till "en app som betjänar en kund på ett värdnamn" är fyra separata
driftsättningar. Sidorna som tabellen länkar till är på engelska.

| Yta | Publik | Besvarar |
|---|---|---|
| [Control plane](/platform/control-plane) | plattformen | den delade katalogen som varje app registrerar sig mot – tenanter, scopes, roller, rättigheter, administratörsloggen |
| [Console](/platform/console) | Substrats operatörer | *driv plattformen* – hela flottan, varje tenant, provisionering, granskningsloggen |
| [Router](/platform/router) | inkommande trafik | `hostname → (tenant, scope, surface)`, sedan dispatch |
| [Dashboard](/platform/dashboard) | en kunds administratör | *driv min organisation* – bara deras tenant |

Uppdelningen som spelar störst roll är **konsolen mot dashboarden**: samma plattform, motsatt publik
och motsatt sprängradie. Konsolen är operatörens bakkontor – alla tenanter, inloggning för
personalen. Dashboarden är kundens hem – en tenant, registrering för kunder. Ingen av dem kallas
"portal", ett ord som är reserverat för en *apps* egen yta för slutanvändare.

Dashboarden är själv en Substrat-app, vilket är den användbara sortens egen hundmat: tenantmodellen
fungerar antingen för plattformens egen produkt eller inte.

Dess form är värd att känna till innan du letar efter något i den. Varje app har **fyra flikar**:
*Overview*, *Deployments*, *Data* och *Settings*. Allt som gäller mer än en app är en teamsida i
vänstermenyn, avgränsad med ett appfilter: *Observability* (kapitel 12) och *Audit* (kapitel 13)
ligger under **Operate**, bredvid Domains, Integrations, Team och Billing under **Configure**.
Regeln är medveten: en femte flik på appen är nästan alltid ett filter på en teamsida i stället.

Fyra driftsättningar till står bredvid de fyra:

- **Byggstudion**: där en app skrivs med en agent, mot sin egen arbetsyta och sina egna
  ögonblicksbilder.
- **Worker för utgående trafik**: hoppet som varje utgående anrop från en dispatchad app tar, och
  som upprätthåller versionens deklarerade tillåtelselista (kapitel 10).
- **Den driftade utfärdaren**: en OIDC-leverantör som appar kan logga in användare mot. Den körs som
  en app, med en egen administratörskonsol och inloggningslogg, i stället för som en särskild
  plattformskomponent, eftersom autentisering är en skarv och inte något som kärnan äger
  (kapitel 6).
- **Det sociala reläet**: plattformens relä för inloggning. Det håller en OAuth-klient per
  uppströmsleverantör, som GitHub, där ingen tenant kan nå den, så att en installation kan erbjuda
  social inloggning utan att registrera en egen klient. Det är också det enda stället som kan visa
  upp ett klientcertifikat, vilket är hur BankID når en installation som inte har någon egen
  certifikatbindning.

## Livscykeltillstånden, i drift

Kapitel 2 räknade upp dem. Här är vad vart och ett *betyder* när du är personen som bestämmer.

| Tillstånd | Betjänar trafik | Data | Går att ångra |
|---|---|---|---|
| `provisioning` | nej | skapas | – |
| `active` | ja | levande | – |
| `suspended` | **nej**, stänger | intakt | ja |
| `archiving` → `archived` | nej | intakt | ja |
| `reaped` | nej | **borta** | **nej** |

Tenanter har en parallell stege, där `deleting` är det respittillstånd som går att ångra och som gör
varje scope under det overksamt utan att återta något.

Två saker att ta in:

**Avstängning är det skarpa vapnet.** Den verkar vid nästa anrop, eftersom routern inte cachar
rutter och `getScope` kontrollerar katalogen igen. När en kund måste sluta betjänas *nu* är det här
spaken, och dess omedelbarhet betalas med en katalogläsning per anrop.

Avstängning håller också schemalagt arbete och bakgrundsarbete. En livscykeldeklaration i routern
kan göra den trafikspärren till något som plattformen äger. För ett snävare ingrepp kan personalen
stoppa en moduls systemarbete i ett scope (kapitel 11), medan tenanten kan stänga av en peers åtkomst
mellan sina egna appar (kapitel 8). De spakarna har olika ägare och olika räckvidd; välj den som
passar arbetet du behöver stoppa.

**`archived` är inte `deleted`.** Byten finns kvar och kostar pengar. Att flytta till `reaped` är
det som frigör dem, det går inte att ångra, och – enligt kapitel 11 – ingenting gör det automatiskt
om inte en lagringsperiod har konfigurerats. Om din mentala modell är "arkivering städar upp", så
gör den inte det. Att radera en app från dashboarden är den andra vägen: det raderar scopet och
varje kopia av det.

## Fyra fel, fyra instrument

Säkerhetskopiering är där folks mentala modeller oftast är fel, eftersom "säkerhetskopia" är fyra
olika saker här.

| Det som går förlorat | Det som täcker det |
|---|---|
| Ett scopes data, felaktigt ändrade | **PITR i Durable Object** – ~30 dagar, kontinuerligt, per scope. En destruktiv tillbakaspolning av den levande appen. |
| Ett scope, bortrensat | **Kopian som bortrensningen tar först.** En bortrensning går inte att ångra, så kontrollplanet sparar en dump med full återgivning *innan någon byte försvinner* och registrerar dess adress på posten i administratörsloggen. |
| Ett scope, som behövs någon annanstans | **`scope pull` / ögonblicksbilder** – en icke-destruktiv kopia som lämnar den levande appen i fred. |
| **Själva katalogen** | **Den schemalagda säkerhetskopieringen av katalogen.** |

Den sista raden är den som de andra inte kan täcka, och det är värt att förstå varför.

Katalogen är ett enda Durable Object. Förlora den och **inget scope kan hittas**, trots att varje
scopes data ligger där helt intakta. PITR hjälper inte: PITR spolar tillbaka en databas som
fortfarande finns, och att inte ha något att peka den på är ett annat fel. Och inget scope kan bygga
upp kartan igen underifrån, eftersom ett scope inte känner till sin egen tenant, sitt värdnamn eller
sin bundna version.

Så kontrollplanet säkerhetskopierar sig självt: en schemalagd dump av hela katalogen – tenanter,
scopes, värdnamn, appar, rättigheter, identiteter och granskningsloggen – till en objektlagring
utanför DO:t, en gång per dag, med 30 kopior sparade.

Två detaljer i den designen är värda att låna till allt liknande. Takten härleds genom att läsa den
nyaste sparade kopian i stället för från en separat timer, så en missad körning tas igen vid nästa
genomgång i stället för att hoppas över. Och lagringen rensas först **efter** att en ny kopia har
landat, så en misslyckad säkerhetskopiering kan aldrig vara det som raderar den sista goda.

Den tredje detaljen lärdes den hårda vägen. Dumpen växte ur kontrollplanets minne, och under två
månader startade varje schemalagd säkerhetskopiering om katalogens objekt och sparade ingenting,
medan regeln för takten ovan plikttroget försökte igen vid varje genomgång. Säkerhetskopieringen
flyttar nu en sida i taget, och en misslyckad kopia avvaktas i stället för att försökas igen direkt.
Lärdomen är allmän: ett självläkande nytt försök gör en säkerhetskopia som inte får plats till ett
återkommande avbrott, så räkna ut kopians storlek innan du litar på schemat.

RPO ≤ 24 h, RTO ≤ 1 h för en förlorad katalog, och återställningen är repeterad, inte bara designad
– rundturen körs i kontraktssviten mot båda adaptrarna: fånga, låt dem gå isär, återställ, fortsätt
betjäna.

**Återställning ersätter.** Dumpens innehåll *blir* katalogen; allt som skapats sedan dess är borta.
En sammanslagning skulle tyst fläta ihop två historiker för samma tenant, så att ersätta är den
ärliga semantiken, och återställningen vägrar en katalog som fortfarande har tenanter om inte
begäran uttryckligen säger att den ska skrivas över – ett skydd mot den realistiska risken att en
återställning spelas upp mot ett kontrollplan som redan har återhämtat sig.

Det som den **inte** täcker, sagt rakt ut: hinken för säkerhetskopior ligger i plattformens eget
konto. Den överlever att katalogen går förlorad; den överlever inte att kontot går förlorat. Och en
återställning för inte tillbaka det som aldrig fanns i katalogen – personallistan, workerns
hemligheter, eller nyckeln som någon förseglad inloggningsuppgift förseglades med.

## Var du ska titta när något är fel

Kapitel 12 och 13 beskriver instrumenten. Det som spelar roll när något är fel är vilket av dem som
bevittnade det du frågar om, eftersom att sträcka sig efter fel instrument är det vanliga skälet
till att en utredning kör fast:

| Fråga | Instrument | I dashboarden |
|---|---|---|
| Är det långsamt, eller misslyckas det, för alla? | routertrafik (stickprov) | Observability → Traffic, Health |
| Vad gjorde det här anropet, och vad skrev det ut? | anropsrad och `ctx.log`-rader | Observability → Logs, sökt på anrops-id |
| Vad betyder det här nekandet? | problemdokumentets `type` | sidan på den URI:n, under `/errors/` |
| Vad hände med den här posten, och vem gjorde det? | utkorgen, via `readHistory` | appens flik Data → en post |
| Varför finns den här händelsen? | `causedBy` | en posts händelse → *Why?* |
| Hanterade konsumenten den någonsin? | leveransjournalen | en posts händelse → *What did it do?* |
| Allt som det här anropet ändrade | `invocation_id` | en posts händelse → *Same call* |
| Har det här jobbet slutat köras? | svepkörningar, färskhet | Observability → Schedules |
| Varför nekades den här personen? | nekandeloggen | Observability → Flow (hälsa per operation) |
| Vem ändrade den här appens konfiguration? | administratörsloggen | Audit |
| Vem tittade på den här tenantens data? | åtkomstloggen | ingen vy än: den töms till R2 (kapitel 13) |
| Agerade plattformen på det som appen bad om? | journalen över plattformsuppdrag | Settings → Integrations |

Lägg till det svepets rapporter från kapitel 11 (`retrying`, `deadLettered` och `errors` per enhet),
som är signalen om att bakgrundsarbetet försämras i stället för att misslyckas högljutt.

## Ett kort diagnosregister

Symtom vars orsak sällan finns där du först tittar:

**"Driftsättningen blev grön och produktionen är oförändrad."** En push är ingen driftsättning.
Kontrollera om versionen lyftes, och om scopet är bundet till den.

**"En tenant är trasig, alla andra mår bra."** Mycket troligt en misslyckad migrering i det scopet.
Det stänger och betjänar ingenting, med avsikt. Felet namnger steget
(`migration failed for <modul>@<version>`); leta efter det i appens loggar. Scopets
`migrationFailure` skrivs bara där värden som äger katalogen också kör appens moduler, så för en
hostad app säger ett tomt fält ingenting.

**"Händelsen skickades men ingenting hände."** Öppna händelsens träd *What did it do?*, som är
leveransjournalen. Om konsumenten finns i scopet, kom ihåg från kapitel 5 att den **inte försöker
igen** – ett misslyckande är slutgiltigt för det paret, och att vänta löser det inte. Om det är en
utförare, kontrollera `next_attempt_at`: den kan vänta med ökande intervall, eller redan ha blivit
obeställbar vid `maxAttempts`.

**"Appen bad om något och det tog en kvart."** Plattformsuppdraget väntade på svepet. Appen flaggar
inte sina svar, så routern knuffade aldrig igång en tömning. Koppla in `onPlatformRequests` när
stubben skapas (kapitel 5). Om uppdraget aldrig avslutas alls, hitta det i journalen över
plattformsuppdrag (Settings → Integrations för en kopplings uppdrag). En hanterare som fortsätter
att kasta lämnar uppdraget väntande i ungefär ett dygn och låter det sedan misslyckas, med det
senaste felet sparat.

**"Observability visar ingen trafik för en app som uppenbarligen används."** Antingen är versionen
äldre än anropsloggen, eller så är loggen monterad under några rutter, eller så har den ingen
`routerSecret` och verifierar ingenting. Alla tre ger tystnad i stället för ett fel (kapitel 12).

**"Återkommande arbete slutade."** Kontrollera scope-sveparens förteckning. Larmet **upphör när
förteckningen är tom**, och förteckningen underhålls av `/internal/provision` och
`/internal/delete-scope` i stället för att läsas från en katalog. Ett scope som aldrig anropade
`noteScope` sveps inte – vilket inkluderar varje scope som provisionerades innan dess app kopplade in
en svepare, tills en avstämning eller en ny provisionering noterar det. Och ett scope i
förteckningen kan ändå registrera varje körning som `failed`: en schemaläggning som en **publicerad
modul** deklarerar körs som den modulen, så tenanten måste ha modulens rättighet, inte bara appens.

**"Ett meddelande skickades och kom aldrig fram, och appen ligger på leveransmäklaren."** Öppna
*Data › Delivery*: varje väntande meddelande säger varför det väntar, om dess mottagare är pausad
efter fel, bromsad av en `Retry-After`, eller köad bakom ett tidigare meddelande med samma
ordningsnyckel. Ett som aldrig kommer att tas emot ligger i *Dead letter*, där det kan skickas igen
eller kasseras i fjorton dagar (kapitel 5).

**"Lyftet nekades och ingenting ser fel ut."** Läs nekandet; tre är nya. En listad apps ändring som
rangordnats som brytande behöver en ny huvudversion (kapitel 10). En version som byter namn på den
rättighetsnyckel som dess installationer har skulle lämna dem strandade: tilldela den nya nyckeln
först, eller lyft med `--ack-entitlement-change` och acceptera att de svarar `not_found` tills den
har tilldelats. Och en namngiven miljös servering bedöms mot det som *den miljön* serverar, inte mot
produktionen.

**"En fork för en förhandsversion nekas som för stor."** Antingen skulle kopian flytta fler rader än
`--max-rows` tillåter, och nekandet namnger antalet och de största tabellerna, eller så är
källscopets databas över 4 GiB, vilket en mellanlagrad kopia inte kan committa, och nekandet namnger
storleken. Forka ett urval med `--sample` (kapitel 10).

**"En användare citerar ett fel och jag kan inte hitta det."** Be om anrops-id:t. Varje svar bär det
som `x-substrat-request-id` och varje problemdokument som `requestId`, och vyn Logs hittar anropet,
raderna det skrev och posterna det rörde utifrån det enda värdet (kapitel 12). Ett fel vars text kom
från en annan tenant eller en uppströmstjänst visar anroparen bara en referens; texten finns på
personalens rad under samma referens (kapitel 13).

**"Ägaren kan logga in men inte skapa något."** Den driftsatta dörren lät dem aldrig gå med. En app
med en operation för att gå med namnger den i `workerDoor({ join })`. Lokalt låter dev-servern folk
gå med av sig själv, vilket är varför det här bara syns när appen är driftsatt (kapitel 3).

**"En inbjuden person loggar in och nekas."** Dörren släpper in en inbjudan utifrån den adress som
utfärdaren har *verifierat*. En utfärdare som inte skickar `email_verified`, eller en person som
loggar in med en annan adress än den som bjöds in, nekas med avsikt. Lösningen är en inbjudan som
inte namnger någon adress, eller rätt inloggning (kapitel 6).

**"En panel visar ett fel där den tidigare inte visade något."** En introspektionsläsning riktad
mot ett scope som driftsättningen inte har, eftersom det aldrig provisionerades där, rensades bort
eller fördes bort, svarar nu `conflict` i stället för en tom historik. Det tomma svaret såg ut som
data; felet säger att du frågar på fel ställe.

**"Behörighet nekad och jag vet inte varför."** Nekandeloggen ger nyckeln och noden. `explain` ger
kedjan. Om behörigheten är på tenantnivå, kom ihåg att den når scopet genom **projektion** – och en
projektion som saknas är ett nej, vilket är den säkra riktningen men också en verklig orsak.

**"Det fungerar lokalt och misslyckas driftsatt."** Adaptrarna är likvärdiga enligt kontraktet, så
misstänk det som inte är modulkod: routerns hemlighet, en bindning, en plattformshemlighet som inte
är satt, en tilldelning som aldrig gjordes. Båda förtroendegränserna stänger, vilket betyder att
symtomet på en saknad hemlighet är ett generellt nekande snarare än ett subtilt felbeteende. Ett
undantag finns i modulkod, eftersom det är databasmotorn och inte adaptern: en Durable Objects
SQLite är snävare än nodes. Den nekar en sammansatt `SELECT` med fler än 5 led, fler än 100 bundna
parametrar, en sats över 100 000 byte, en tabell eller ett resultat med fler än 100 kolumner, och ett
`LIKE`- eller `GLOB`-mönster över 50 byte. Node-adaptern upprätthåller alla utom den sista på
`ctx.sql` med Durable Objects egna meddelanden, så en sats som byggts från modellen eller från en
anropares obegränsade indata misslyckas i dina egna tester i stället för på den driftsatta värden.
Gränsen för `LIKE`/`GLOB` är undantaget: nodes SQLite tillåter fortfarande 50 000, så din testsvit
måste be om den, med `@substrat-run/adapter-sqlite/testing` bland sina `setupFiles`. Ett projekt från
`npm create substrat` har det från början. Utan det går ett långt mönster som byggts från indata
igenom dina tester och misslyckas driftsatt. Värdena och hur de räknas finns i
[SQL limits on `ctx.sql`](/concepts/scope-host#sql-limits-on-ctx-sql) (på engelska).

## Det som ärligt talat inte är löst

Boken slutar med luckorna, eftersom en bok som antyder fullständighet är sämre än en som namnger
kanterna.

- **Katalogen är fortfarande ett enda objekt i kontrollplanet.** Uppdelningen i ett litet globalt
  register och ett objekt per tenant byggs i steg, vart och ett bakom en brytare som är avslagen,
  så varje anrop i produktion läser fortfarande den enda katalogen bakom routerns kantkopia. Det är
  den uppenbara frågan om skalning och sprängradie.
- **Bakgrundsarbete väntar fortfarande på en genomgång.** Mycket av det kan nu köras från objektet
  som äger det, och arbete som förfaller genom en händelse gör det redan, men plattformsuppdragen,
  tömningen till sjön och bortrensningarna flyttas av brytare som är avslagna (kapitel 11).
  Leveransmäklaren som ersätter knuffen och taket för väntande uppdrag är byggd och avslagen som
  standard; tills varje tenant ligger på den misslyckas fortfarande en operation som ger upphov
  till ett trettiotredje väntande uppdrag (kapitel 5).
- **DO-id:n per jurisdiktion är inte byggda.** `eu` och `us` namnger garantier vars
  upprätthållande inte finns än, vilket är varför provisioneringen spärrar dem. `global` är vad
  varje scope är i dag.
- **Konsumenter i scopet försöker inte igen.** Medvetet för v0, och värt att ompröva när appar får
  konsumenter som misslyckas av tillfälliga skäl.
- **Dubbelskickning i scopet över en schemaversion är inte tillgänglig.** Uppskjuten med en design,
  inte övergiven – men ingen plan bör lova ett avvecklingsfönster förrän den finns.
- **Läsningar över scopes är en sammanvikning, inte en join.** Frågor över hela flottan kostar en
  läsning per scope. Projektioner och D1 per tenant är de nuvarande svaren, och kostnaden för
  spridningen till många scopes vid behörighetsprojektion för en mycket stor tenant är en uttalat
  öppen fråga.
- **Sjöns gateway är implementerad men avslagen tills den konfigureras.** Den är avgränsad till en
  tenant och bara kuvert, personalen kan läsa vilken tenant som helst och ett team sin egen över ett
  fönster på 31 dagar, och den har inte körts mot den riktiga sjön. Ingen skärm använder den än.
  Nyttolaster förseglas per subjekt på vägen till sjön, men rader som skickades före förseglingen
  har sina i klartext (kapitel 13).
- **Lagring mäts men prissätts inte, och kvoter upprätthålls inte.** Dagliga stickprov och
  avläsningar på begäran rapporterar byte med täckning och färskhet. De är ännu ingen
  lagringsfaktura, och en rättighets kvot är fortfarande information som en modul kan agera på
  snarare än en gräns som plattformen upprätthåller (kapitel 14).
- **Den publicerade assistentmodulen har en användare, plattformen.** Den är publicerad, och
  byggstudion registrerar sina turer i den. Ingen demoapp sätter samman den än (kapitel 7).
- **Lager är byggda och inte i drift.** Grafdrivrutinen är registrerad, och det driftade flödet för
  utgåvor som skulle låta en hålla data är inte inställt. Inget lager delas mellan appar
  (kapitel 2).
- **Vad som händer med en installation på en tidigare huvudversion vid dess slutdatum är inte
  bestämt.** Brytande ändringar i en listad app är nya huvudversioner med egna skript, och varje
  installation flyttar när dess tenant väljer det (kapitel 10).
- **Ett plugin kan inte leverera skärmar, och tillägg av typen extension finns inte.** En andra app
  kan hämta sina personer från den första och anropas som personen, men hur dess skärmar når appen
  den hör till är öppet, och det finns ingen yta för extensions, inget samtycke och ingen katalog
  (kapitel 8).
- **En apps egna kopplingar håller inloggningsuppgiften i klartext.** De fungerar när de levereras
  privat, och deras hemligheter måste namnge de värdar de skickas till. Att i stället injicera
  inloggningsuppgiften vid hoppet för utgående trafik är byggt och avslaget, och den listade
  nivån, där en annan app binder din koppling, är inte byggd (kapitel 5).
- **Utförare håller scopets tur på den lokala SQLite-adaptern** och inte på Durable Objects. De två
  värdarna skiljer sig bara under en långsam koppling, men de skiljer sig.
- **Övergångar vid tilldelningars utgång och facetternas aktualitet kontraktstestas bara på
  SQLite**, eftersom DO-värden inte tar någon klocka. Båda värdarna kör samma SQL; bara en kan
  testas över tidens gång.

[What Substrat doesn't have (yet)](/guide/what-substrat-lacks) (på engelska) är den underhållna
versionen av den här listan.

## Vart du går härnäst

Du har nu formen. Referensen är rätt verktyg härifrån, och den är på engelska:

- Bygga något – [Getting started](/guide/getting-started), sedan
  [todo walkthrough](/guide/walkthrough-todo), sedan [The model](/concepts/model).
- Välja en publicerad modul – [What is a published module?](/engines/) och de fem sidor som var och
  en har.
- Rita skärmar – [Building screens](/elements/).
- Sälja din produkt till många företag – [Building a platform](/guide/building-a-platform).
- Leverera – [Deploying an app](/guide/deploying) och
  [Environments & previews](/guide/environments-and-previews).
- Fakturera dina egna kunder – de publicerade modulerna [metering](/engines/metering/) och
  [invoicing](/engines/invoicing/).
- Drift – de fyra [platform surfaces](/platform/).

Och om du är en agent snarare än en person: [Agent rules](/guide/agent-rules) är sidan att läsa
innan du skriver någon kod, och [llms.txt](/llms.txt) är registret.

---

*Där slutar boken. [Tillbaka till början →](/sv/bok/)*
