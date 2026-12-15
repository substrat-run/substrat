---
description: "En app som mäter och fakturerar sina egna kunder, och plattformen som mäter en tenant: vad som räknas, vad som prissätts, och vad (som lagring) som mäts men ännu inte prissätts."
---

# 14. Mätning och fakturering

Två olika ämnen delar de här orden, och att blanda ihop dem leder till felaktiga designer åt båda
hållen:

- **En app som fakturerar *sina* kunder.** En supportdesk som tar betalt för AI-svar, eller ett
  servicebolag som fakturerar timmar och delar. Det är domänlogik, så det hör hemma i publicerade
  moduler och appar.
- **Plattformen som fakturerar en *tenant* för att använda Substrat.** Installerade appar,
  licensierade publicerade moduler, anropade modeller, lagring som hålls. Det är plattformslogik,
  så det hör hemma i kontrollplanet.

De delar en princip, och den är den röda tråden genom kapitlet: **räkna exakt, prissätt separat, och
låt aldrig ett pris ändra ett antal.**

## Del ett: en app mäter sina egna kunder

### Mängder, inte priser

Den publicerade mätningsmodulen registrerar *hur mycket*. Den har ingen valuta, inget pris per
enhet, ingen plan och ingen aning om vad något kostar. Den gränsen är dragen med avsikt. En kund
avrundar annorlunda, en annan ger mängdrabatt, en tredje ändrar pris mitt i månaden. Inget av de
besluten kan vara fel för *varje* app, så enligt testet i kapitel 7 hör inget av dem hemma i en
publicerad modul. Det som skulle vara fel för varje app är att tappa en enhet eller räkna en två
gånger, så det är det som den publicerade modulen äger.

En **mätare** har en nyckel, en enhet och en sort:

- en **räknare** summerar det som registreras (använda tokens, skickade meddelanden);
- en **nivåmätare** registrerar en nivå och tar det högsta värdet inom ett fönster, och för den
  senaste nivån vidare till fönster där ingenting registrerades (platser, lagrade dokument).

En mätares sort och enhet **fryses** när de har satts. En räknare som senare blev en nivåmätare
skulle tolka om varje post som redan skrivits.

### Att registrera, och invarianterna som gör det säkert

```ts
// inside the vertical's own operation, in the same transaction as the work
recordUsage(ctx, {
  meter: 'ai.tokens.output',
  qty: String(outputTokens),
  subject: { entityType: 'conversation', entityId: conversationId },
  dedupeKey: `${turnId}:out`,
});
```

Den publicerade modulen sätts samman **genom anrop** (kapitel 7), och det valet spelar större roll
här än någon annanstans. Användningsposten committas i samma transaktion som arbetet den mäter. Det
finns inget glapp där ett svar levererades och dess tokens inte registrerades, eller där tokens
registrerades för ett svar som rullades tillbaka.

Det den publicerade modulen nekar:

- **En upprepning med samma nyckel mot dubbletter** returnerar den ursprungliga posten, markerad som
  dubblett, och skickar ingenting. **Samma nyckel med en annan mängd** kastar. Det är ingen
  upprepning utan två olika påståenden om en händelse, och ett av dem är fel.
- **En post daterad inom en stängd period** kastar. När en period väl är stängd kan dess tal inte
  ändras under en faktura som byggts från dem.
- **En post daterad mer än fem minuter in i framtiden** kastar. Stängningshorisonten flyttas bara
  framåt, så en post daterad efter en stängning som inte har skett än kunde hamna utan att räknas av
  någon period alls.
- **En negativ nivåmätare**, eller en post mot en inaktiv mätare, kastar.

### Att stänga en period

`closePeriod` summerar varje mätare över ett fönster och fryser resultatet som **periodrader**.
Stängningar är monotona: en ny period får inte överlappa en som redan är stängd. Den skickar
`metering.period-closed` med raderna i nyttolasten, fyllig som kapitel 5 kräver, så att en konsument
aldrig behöver läsa tillbaka. **Ingenting schemalägger en stängning.** När en period slutar är ett
affärsbeslut (kalendermånad, avtalets årsdag, på begäran), så det tillhör appen.

### Där priset kommer in

Appen håller prislistan, i sin egen tabell, med sin egen behörighet. Supportdeskens referensapp
sparar priser per mätare med ett giltighetsdatum, och prissätter användning för visning genom att
koppla varje post till det pris som gällde när den registrerades. En prisändring nästa månad
prissätter inte om förra månaden.

### Att lämna över till fakturering

Fakturering är den andra halvan, och den sätts samman **genom händelse**. En app eller publicerad
modul skickar en fakturerbar händelse, och den publicerade faktureringsmodulen konsumerar den in i
kundens enda öppna **fakturaunderlag**: mängden rader som en verklig faktura kommer att utfärdas
från. I dag konsumerar den tre händelser: en avslutad arbetsorder, en lagd handelsorder som betalas
mot faktura, och en stängd period i en tidrapport.

Varje rad kopierar sitt pris från händelsens nyttolast när den skrivs, så förra månadens arbete
faktureras aldrig till dagens pris. Ett underlag har en valuta, som kontrolleras vid varje
skrivning. När det väl har exporterats är det **oföränderligt**, vilket är varför fakturering inte
har några exporter i scopet (kapitel 5): ingenting får anropa mitt i och ändra ett underlag som
bokföringen redan har.

Två luckor är värda att säga rakt ut:

- **Mätning matar ännu inte fakturering.** Fakturering konsumerar inte `metering.period-closed`.
  Den avsedda formen är att appen prissätter de stängda raderna med sin egen prislista och skickar
  dem som en fakturerbar händelse. På faktureringens sida är det en ny konsumerad händelse som bara
  lägger till, designad och inte byggd.
- **Ingenting konsumerar exporthändelsen.** Ingen bokföringskoppling tar emot ett exporterat
  underlag i dag. Den bokföringskoppling som finns läser bokföring *från* huvudboken och skriver
  bara tillbaka beslut om leverantörsfakturor, och dess återskrivning har en uppmätt gräns
  nedskriven bredvid sig.

Att ta emot pengarna är en separat del, och en första finns. En Stripe-koppling öppnar en driftad
kassa genom **tenantens eget** Stripe-konto och landar utfallet i appen som en
leverantörsoberoende betalningsändring. Den är inte kopplad till ett fakturaunderlag: en app som
vill att en betald faktura ska stänga ett underlag skriver den kopplingen själv.

## Del två: plattformen mäter en tenant

### Mät, fakturera inte

Plattformens regel är **räkna det som kan räknas exakt, märk det som inte kan, spara ingen
faktura**. Användning registreras som fakta, och ett tal som kommer från stickprov, som anrop,
säger att det är en uppskattning. Priser och marginaler tillämpas när någon läser, och ingenting
sparar en beräknad avgift. Så en prisändring kräver aldrig en datamigrering, och ett antal trasslas
aldrig ihop med ett tal som var ett kommersiellt beslut.

Den kommersiella designen namnger fyra mätare. Här är läget för var och en:

| Mätare | Räknar | Läge |
|---|---|---|
| **1. Grundavgift** | aktiva tenanter och aktiva scopes | räknas, i drift |
| **2. Licensiering av publicerade moduler** | rättigheter, grupperade efter nyckel och plan, med utgångna räknade för sig | räknas, i drift |
| **3. Användning** | modellanrop som plattformen tillhandahåller, med tokens och listpris | **räknas**, och prissätts vid läsning |
| | sparad händelsehistorik | mätbar i sjön, och ingenting läser den än |
| | lagring (scope-databaser) | **stickprov dagligen** och läses på begäran, per tenant. Inte prissatt |
| | API-anrop | **uppskattas** per dag, per tenant, app och scope, från stickprov på trafiken. Inte prissatt |
| | driftad byggtid | **räknas** per lyckat bygge, per tenant och app |
| | kodgranskningar | **räknas**, prissatta till noll bredvid vad var och en skulle kosta, med en daglig utgiftsgräns per tenant |
| | det plattformen betalar för (rader, lagring, processortid, anrop, containrar) | **räknas** per stängd dag, per tenant, app och scope, och prissätts vid läsning |
| **4. Nätverkstransaktioner** | ordrar som flödar mellan tenanter | går inte att räkna, eftersom det flödet inte finns |

Mätare 1 och 2 är sammanvikningar över katalogen, beräknade vid läsning och aldrig sparade.
Operatörer ser dem, och modellanvändningen, i konsolens vy **Meters**, med ett kort per tenant på
varje tenant.

"Beräknad vid läsning" har ett hål, och det handlar om tid: en sammanvikning över katalogen svarar
för nu, inte för en dag som har varit. Så plattformen **fångar nu också användning dag för dag**,
eftersom en dag som har varit inte går att återskapa senare. En rad per UTC-dag, tenant, app och
scope räknar anrop, uppdelade efter statusklass och märkta som uppskattningar. En ögonblicksbild per
UTC-dag och tenant registrerar mätarna: status, scopes efter status och efter app, och varje
rättighet med sitt utgångsdatum. Båda tas av dagens första genomgång i en katalogtransaktion. En
apps **ägarskap** hålls som en historik av perioder i stället för en nuvarande ägare, så en slug som
raderats och registrerats igen av någon annan fortfarande fakturerar den byggare som ägde den då.
Ingenting i faktureringens sammanställningar rensas förrän en lagringsperiod har bestämts.

### Vad plattformen betalar, per tenant och dag

De mätarna räknar vad en tenant *har*. Vad en tenants arbete *kostar* är en annan fråga, och fram
till nyligen kunde plattformen nästan inte fördela något av sin egen infrastrukturräkning. Nu håller
den schemalagda genomgången en **daglig kostnadssammanställning**: en rad per stängd UTC-dag, per
skript, scope, objektklass och fakturerad dimension, som bara innehåller kostnadsunderlag. Lästa och
skrivna rader, lagring och databastid kommer från exakta aggregat; processortid och databasanrop
kommer från stickprov och bär sitt konfidensintervall. Leverantörens egen analys sparar ungefär
nittio dagar, så en dag som inte sammanställs i tid är borta, vilket är varför sammanställningen
måste komma före allt som läser den. Varje rad fördelas genom katalogen på en tenant, en app och dess
ägare *den dagen*. Ett objekt som inget scope registrerades för rapporteras för sig, utan tenant, i
stället för att gissas.

Den första mätningen var lärorik. Skrivna rader var ungefär 95 % av kostnaden, och forkar för
förhandsversioner ungefär 84 % av den, vilket är varför förhandsversioner nu skapas när du ber om en
(kapitel 10).

Ett scope är ett Durable Object, och leverantören fakturerar rader per objekt, så dess analys kan
inte skilja en apps operation från plattformens eget arbete i samma objekt: en forks laddning, en
migreringsgenomgång, en tömning, en rensning. Så scope-värden räknar det själv, varje sats lästa och
skrivna rader fördelade på ingången som körde den, som en analyspunkt per anrop och inga egna rader.
Det är det som gör "ditt arbete" och "plattformens arbete" till två tal.

**Påslagsschemat gör kostnad till ett pris, vid läsning.** Det är data, inte kod: ett standardvärde
plus åsidosättningar per tenant, per fakturerad dimension och per sort (live eller förhandsversion),
där den mest specifika raden vinner. Rader är **daterade och redigeras aldrig**, så en dag som har
varit prissätts alltid med det påslag som gällde den dagen och att ändra ett pris prissätter aldrig
om historiken. Personalen ändrar det, varje ändring är en rad i administratörsloggen, och en ändring
daterad före i dag nekas. De förifyllda standardvärdena är 100 %, förhandsversioner till
självkostnad, och modellanrop till 30 %. Byggstudion hade tidigare sina egna 20 % och läser nu samma
rad, så ett modellanrop från studion prissätts till 30 %.

**Modellanrop har ett andra konto.** Huvudboken nedan rapporteras av appens modellvärd själv. Varje
stängd dag vägs mot leverantörens egen gateway- och inferensanalys, per tenant, scope och modell,
till rader för matchade, avvikande, bara i huvudboken och bara i gatewayen. Huvudboken rättas aldrig
från någon av sidorna; en lucka anmäls till personalen, så att den syns i stället för att tyst stängas.

### Rättigheter: licensen, inte upprätthållandet

En rättighet är en rad som namnger en tenant och en nyckel, valfritt med en plan, en kvot och ett
utgångsdatum. Kärnan upprätthåller **närvaro och utgång**: en modul vars nyckel tenanten inte har
registreras inte, så dess operationer går inte att slå upp (kapitel 3). `plan` och `quota` är
**bara uttryck**. En modul kan läsa dem genom `ctx.entitlement(key)` och agera på dem, men
**ingenting i plattformen upprätthåller en kvot**.

### Modellanvändning, från början till slut

Modeller som plattformen tillhandahåller är den enda delen av användningen som är komplett från
anrop till pris:

1. En app anropar en modell genom **modellvärden**. Det sker *runt* en operation, aldrig inuti en,
   eftersom ett modellanrop är en nätverksrunda på flera sekunder (kapitel 4).
2. Värden slår upp leverantören med inloggningsuppgifter som plattformen håller, gör anropet och
   bygger en **användningsrad**: antal tokens, listpriset beräknat på plattformens sida från en
   genererad prislista, och fem nycklar för fördelning (tenant, scope, app, version, operation).
3. Appen registrerar den raden genom sin egen operation, som ger upphov till den som ett
   plattformsuppdrag, atomiskt med vad svaret än ändrade.
4. Plattformens tömning kontrollerar att radens tenant, scope och app stämmer med scopet den tömdes
   från, så att en app inte kan fakturera ett modellanrop till någon annan, och skriver den till
   katalogen. Skrivningen är idempotent på anrops-id:t och sparas i 400 dagar.
5. När personalen läser sammanfattningen prissätts varje rad med påslagsschemats pris för
   modellanrop som gällde för dess tenant den dagen: 30 % om inte personalen har satt en daterad rad
   för den. Ingenting sparar resultatet.

Två fördelningsbuggar hittades genom att titta i huvudboken och finna den tom. En driftad apps
användningsrad märktes med dess paketnamn medan katalogen känner ett scope efter dess slug, så varje
driftad rad föll på kontrollen i steg 4 och ingenting nådde huvudboken. Och en tur i byggstudion
mättes i studions eget scope i stället för mot teamet den kördes åt. Båda är åtgärdade: raden
arkiveras under scopets app, och en tur räknas mot sitt team.

Två tal finns, och båda är korrekta. Plattformens listpris plus marginal är vad plattformen tar
betalt av tenanten. Appens egen prislista är vad tenanten tar betalt av *sina* kunder. Att stämma av
dem är tenantens sak.

Ett känt hål: en app som har modellbindningen kan anropa den direkt, utanför modellvärden, och det
anropet hamnar inte i huvudboken. Det syns däremot i det andra kontot ovan, som ett anrop genom
gatewayen utan rad i huvudboken, eller som ett som ingenting kan fördela.

### Lagring: det ärliga svaret

**Lagring mäts, men prissätts inte än.** Den är summan av en tenants scope-databaser, var och ens
storlek som Durable Objects SQL-API rapporterar den (`page_count × page_size` på SQLite). Det finns
två avläsningar av den.

Talet för **lagrat** finns i konsolens vy Meters och på varje tenants sida. Det täcker varje scope
som har data, arkiverade och avstängda inräknade, eftersom deras lagring behålls tills de rensas
bort. Den schemalagda genomgången tar stickprov på varje scope högst en gång per dag. Ett scope som
serverar läses bara när en annan del av samma genomgång redan har väckt det; ett scope som inte
serverar läses ändå, eftersom ingenting annat väcker det. Genomgången behåller ett stickprov per
scope och dag i tretton månader, och ett bortrensat scopes dagar stannar under samma tretton
månader, så att månaden då det rensades bort fortfarande kan faktureras. Talet säger hur många
scopes det täcker, hur gammalt dess äldsta stickprov är och hur många scopes vars senaste läsning
misslyckades, och det kallas en total bara när det täcker varje scope, inget misslyckas och varje
stickprov är under två dygn gammalt.

Den **levande** avläsningen är en knapp på tenantens sida. Den väcker varje scope som den läser, så
den väntar på att bli tillfrågad.

Det som båda lämnar utanför, och säger att de lämnar utanför:

- **Bilagefiler.** Bilagerader registrerar sin egen storlek i byte, men byten bor i en blob-lagring
  i stället för i scopet. Talet för lagrat behåller det som de raderna summerar till bredvid sig,
  som ett eget tal per scope och dag, aldrig inräknat.
- **D1-databaser per tenant.** De är separata databaser.
- **Sjöns kolumn `bytes`** (kapitel 13), som registrerar varje händelses serialiserade storlek när
  den skickas. Summerad per tenant efter borttagning av dubbletter är den exakt, men den mäter
  **händelsehistorikens volym**, inte databasens storlek. Den utesluter ett scopes nuvarande rader,
  dess index, dess bilagor och varje rad som en uppdatering skrev över. Den är ett försvarbart
  underlag för att fakturera lagring av historik, och den är ingen lagringsmätare.

En avläsning täcker högst en sida av tenantens scopes och säger när den är ofullständig: en sida som
återstår att läsa, eller ett scope vars läsning misslyckades. En summa kallas en total bara när en
enda sida täckte varje scope och vart och ett svarade. En vandring över flera sidor gör det aldrig,
eftersom katalogen kan ändras mellan sidorna. De dagliga stickproven är det som ett tal i GB-månader
skulle byggas från, men en lagringsrad på en faktura kräver fortfarande ett beslut: hur dagar som
genomgången inte tog stickprov på ska prissättas, eller om byte i händelsehistoriken är enheten som
säljs i stället.

### Anrop uppskattas, de faktureras inte

Routerns datapunkter per anrop (kapitel 12) är stickprov. Den dagliga fångsten ovan gör dem till ett
tal per dag, och varje sådant tal säger att det är en uppskattning. Det räcker för att rita ett
diagram och inte för att sätta på en faktura. En läsning skickar ingen händelse, så ryggraden kan
inte heller räkna API-anrop exakt.

### Vad en tenant ser

Dashboardens sida **Billing** visar ett team dess verkliga rättigheter och dess uppmätta användning,
för ägare och administratörer: databasbyte från stickprov, uppskattade dagliga anrop och modellanrop
med de tokens som leverantören rapporterade, plus ett diagram per dag med anrop och tokens staplade
efter app.

Under det visar **Platform usage** vad teamets användning av plattformen skulle kosta: per dag,
uppdelat efter app eller efter live och förhandsversion, prissatt från den dagliga sammanställningen
och påslagsschemat, med varje mätare namngiven och den som en dag mest gick åt till förklarad.
Kodgranskningar visar samma sak: vad de skulle kosta, och vad som debiterades, vilket är ingenting
medan granskaren är i förhandsversion. Det här är priser, och ingenting tar betalt för dem: mät,
fakturera inte.

Omsorgen ligger i hur varje tal beskriver sig självt. Varje tal namnger sin täckning, om det är en
uppskattning, hur färskt det är och om det är en nedre gräns. **Data som saknas ritas aldrig som
noll.** Ett modellanrop vars leverantör inte rapporterade några tokens lägger till i antalet anrop
och lägger inte till några tokens, och en dag utan avläsning skrafferas i stället för att ritas på
noll, eftersom det är olika fakta. Tomt, otillgängligt, avkortat, laddar, misslyckat och "du är
ingen ägare" är sex skilda tillstånd på sidan.

Ingen betalningsleverantör är integrerad på plattformens sida, ingen faktura genereras, och
ingenting tar betalt av en tenant. Plattformen räknar, och operatören fakturerar utifrån de
antalen utanför produkten.

## Formen, en gång till

I båda halvorna är ett fakturerbart antal exakt, utan dubbletter och skrivet i samma transaktion
eller uppdrag som det som det räknar; det som är stickprov, som anrop, märks som en uppskattning och
hålls borta från en faktura. Priset tillämpas senare, av den som äger det kommersiella beslutet:
appen för sina kunder, plattformen för sina tenanter. Det som saknas är också detsamma i båda
halvorna: överlämningen från ett stängt antal till ett dokument som någon betalar.

---

**Nästa:** [I drift →](/sv/bok/15-operating-it)
