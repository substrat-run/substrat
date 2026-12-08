# 7. Publicerade moduler, appar och sammansättning

Kapitel 1 namngav de tre skikten. Det här kapitlet går igenom det mellersta och det översta i
detalj: vad som hör hemma i en publicerad modul, vad som hör hemma i en app, och hur de samarbetar
inuti ett scope. Koden och paketnamnen kallar det första för *engine* och det andra för
*vertical*, så det är i `engines/` och `@substrat-run/engine-workorder` som de här modulerna bor.
Den andra gränsen, mellan appar som var och en äger ett scope, ändrar transaktionen och
identiteten, och den är kapitel 8.

## En publicerad modul är en invariant utan vokabulär

Det finns nio i kodförrådet: arbetsordrar, fakturering, bokning, protokoll, inbjudningar,
mätning, frånvaro, aviseringar och assistent, där de två sista är nyast. Var och en saknar
gränssnitt: appen står för skärmarna och orden som människor läser.

Det en publicerad modul äger är mängden påståenden som aldrig får vara falska:

- en avslutad arbetsorder kan inte gå tillbaka till schemalagd;
- ett exporterat fakturaunderlag är oföränderligt efteråt;
- en protokollpost går bara att lägga till;
- varje ändring skickar en händelse;
- varje operation kontrollerar en behörighet.

Testet för om något hör hemma i en publicerad modul är inte "går det att återanvända". Det är:
**skulle det vara en bugg i vilken app som helst om det här bröts?** Prissättning är inte det –
en kund avrundar annorlunda. Tillståndsövergångar är det.

## En app är allt som en person rör vid

Vokabulär, roller, prissättning, skärmar, arbetsflöde, formen på det API som dess egna skärmar
anropar. En app sätter samman publicerade moduler på samma sätt som ett program sätter samman
bibliotek, förutom att bibliotekets invarianter upprätthålls underifrån i stället för att man
litar på dem.

Kodförrådet innehåller åtta demoappar, varav en är ett plugin till en annan (kapitel 8). Två av
dem är referensimplementationerna. De besvarar olika frågor, och de är referenser *för att de
används*. En demo som ingen kör ruttnar, hur komplett den än ser ut.

- **`demos/todo`: formen.** En postapp byggd framåt från sin deklarerade modell, med delning per
  lista via e-post, även med någon som inte har gått med än, återkallelse, och en React-app som
  skiljer en 403 från en tom lista. Det är också appen som ett plugin hämtar sina personer från
  (kapitel 8). Den sätter samman **ingen publicerad modul alls**. Alla appar behöver inte någon,
  och att låtsas något annat leder till publicerade moduler som finns för att sättas samman snarare
  än för att hålla en invariant. Det är den som ett genererat projekts dokumentation pekar på, och
  den är referensen för den genererade worker-ingången och händelsekontraktet.
- **`demos/ticket0`: en driftsatt app.** En supportdesk som körs i produktion. Den sätter samman
  den publicerade mätningsmodulen genom anrop, körs sandlådeskyddad på den driftade körmiljön,
  skickar och tar emot e-post via ett relä, svarar med en modell runt sina operationer (kapitel 4),
  och levereras genom en push från CI. Det är den att läsa för att se hur en riktig app möter
  plattformen.

## Stjärntopologi: publicerade moduler anropar aldrig varandra

<BlastRadius />

Ingen publicerad modul importerar ett syskon. Ingen. Sammansättning sker genom tre kanaler som
kärnan förmedlar:

1. **Ogenomskinliga referenser** – ett bilagekontrakt binder till `(entityType, entityId)` utan
   att veta vad entiteten är.
2. **Händelser** – en modul reagerar på en annans schemaversionerade händelser.
   Faktureringsmodulen konsumerar `workorder.completed` *och* `commerce.order-placed` – två
   olika domäner – utan att importera en enda typ från någon av producenterna.
3. **Orkestrering som appen äger** – ett synkront flöde som behöver två publicerade moduler kopplas
   ihop i appen, där limmet syns och går att ändra.

Räknestycket är argumentet: kompatibiliteten stannar vid *N* kärnkontrakt i stället för *N²*
par av moduler, och varje publicerad modul versioneras för sig.

Det finns ett följdtest som är värt att minnas: **om två publicerade moduler behöver pratig
synkron kommunikation är de en modul som ritats fel.** Därför är "arbetsordrar +
tidrapportering" en modul snarare än två som anropar varandra hela tiden.

Och om en app märker att den måste *forka* en publicerad modul har modulen dragit sin gräns fel.
Det är en buggrapport om modulen, inte en fork att underhålla.

## Genom anrop eller genom händelse – och det är ett faktum om exporterna

En publicerad modul sätts samman på ett av två sätt, och vilket det är avgör hela dess form.

### Genom anrop

Arbetsordrar, protokoll, bokning, mätning, aviseringar och assistent har den här formen.
Operationerna är tunna: behörighetskontrollen plus en exporterad funktion i scopet. All logik
bor i exporter som går att sätta samman, så en app sveper in dem i sin **egen** transaktion:

```ts
// in the app's operation, same transaction, own permission check
assertAllowed(await ctx.check('fsm:complete-job'));
await ctx.atomic(() => completeWorkOrder(ctx, { orderId, billable }));
await ctx.sql.exec('UPDATE fsm_jobs SET closed_at = ? WHERE order_id = ?', [ctx.now(), orderId]);
```

En transaktion, båda skrivningarna, atomiskt. Appen bygger ut genom sammansättning och aldrig
genom att forka. Lägg märke till `ctx.atomic` från kapitel 4 – det är den som gör det säkert att
fånga modulens fel.

### Genom händelse (fakturering)

Appen **skickar**, modulen konsumerar, och appen läser tillbaka resultaten genom modulens egna
operationer eller genom att konsumera dess händelser in i en sidotabell nycklad på modulens id.

Det finns med avsikt **inga exporter i scopet**. Det är ingen försummelse – att modulen är den
enda som skriver sina rader är det som skyddar oföränderlig-efter-export från en anropare som
inte gjorde klart. Om en app kunde anropa mitt i flödet skulle invarianten bero på att
anroparen gjorde klart.

Vilket sätt en publicerad modul har är ett faktum om dess exporter. Skriv det i modulens
huvudkommentar, så att en frånvaro läses som avsikt och inte som något som ingen hann med.

## Aviseringar: ett tillfälle blir ett varaktigt utskick

Aviseringar är ett användbart exempel på sammansättning genom anrop. Appen vet **varför** någon
ska få höra något: en reparation tilldelades, en bokning flyttades, ett dokument behöver
uppmärksamhet. Modulen vet hur man tillämpar inställningar och registrerar leverans. Plattformen
vet hur man skickar e-post.

<CommunicationFlow kind="notifications" />

Appen anropar `notify(ctx, …)` med ett ämne, mottagare, en mall och en `dedupeKey` som namnger
tillfället. Från en händelsekonsument använder du händelsens id. Modulen registrerar en leverans
per tillfälle, ämne, person och kanal, tillämpar avstängningar om ämnet inte är obligatoriskt,
och renderar appens ord. En mallvariabel som saknas kastar och rullar tillbaka transaktionen.
HTML-variabler escapas.

Varje utskick är ett transaktionellt e-postuppdrag. En rollback lämnar inget att skicka; en
commit lämnar varaktigt arbete åt plattformen. Utfallet kommer tillbaka som `email.sent`,
`email.refused` eller `email.dead-lettered`, och modulen avslutar sin leveranspost utifrån de
händelserna. Appen behöver plattformens tilldelning `emailSender`: utan den avslutas en
registrerad begäran senare som nekad. En konfigurerad MailSender kan skicka via tenantens
brevlåda.

Garantin mot dubbletter gäller modulens leveransrader. **E-posttransporten är fortfarande
minst en gång**: om leverantören tar emot ett meddelande och det misslyckas att registrera det
utfallet kan ett senare försök skicka det igen. Det här är transaktionsgränsen från kapitel 5,
synlig i en funktion som människor använder.

En person kan ta emot vilket ämne som helst som inte är obligatoriskt som en **daglig
sammanfattning** i stället för ett mejl per tillfälle. Modulen håller varje renderat meddelande,
registrerar dess leverans som överhoppad med orsaken `digest`, och en schemaläggning skickar varje
person ett mejl med allt som hållits åt dem när deras äldsta hållna meddelande är ett dygn gammalt:
äldst först, högst femtio per mejl, varje person på sin egen klocka. Den formulerar ingen egen
engelska. En sammanfattning av ett meddelande är det meddelandet, och en sammanfattning av flera
lägger vart och ett under sin egen rubrik. En avstängning vinner fortfarande, både när meddelandet
hålls och igen när det skickas.

Den schemaläggningen går rakt in i en gräns från kapitel 5: ett scope får bara ha ett visst antal
plattformsuppdrag som väntar på tömningen. Så en genomgång skickar till högst så många som det finns
plats för, och håller en reserv för e-post som inte får vänta. En kö töms över flera genomgångar i
stället för att slå i taket.

Modulen är publicerad på npm och används av Handlebar. E-post är fortfarande dess enda kanal.
[The notifications reference](/engines/notifications/) (på engelska) har anropsformen och
förutsättningarna.

## Assistent: konversationsposten och körningen är åtskilda

Den nyaste publicerade modulen är **assistant**. Den äger trådar, en numrerad konversationslogg
som bara går att lägga till i, ett lån som låter en körning skriva, och tillståndet för
verktygsanrop och godkännanden. En värd äger modell-loopen och verktygen.

Den uppdelningen gör den svåra delen lättare att resonera om. Att anropa en modell kan ta tid
och innebära ett nätverk; scopets transaktion från kapitel 4 är fel ställe att vänta på det.
Värden gör korta anrop in i modulen för att registrera framsteg, och gör sedan det långsamma
arbetet utanför. Den numrerade loggen låter en klient som tappat anslutningen fortsätta efter sin
senaste händelse.

<CommunicationFlow kind="assistant" />

En person som har `assistant:use` startar en tur. Värden använder `assistant:run` för att ta
körningens lån och lägga till assistentens händelser. Den nyckeln tillhör en systemprincipal och
nekas i mänskliga roller och former för entitetstilldelning. En körning som ersatts kan inte
fortsätta skriva; varje skrivning på assistentens sida kontrollerar sitt lån. En annan persons
tråd läses som obefintlig om inte anroparen har den separata granskningsbehörigheten, som bara
vidgar läsningar.

För ett verktygsanrop som kräver godkännande binder begäran godkännaren, tråden, anropet, steget,
operationen, exakt indata, driftsatt version, utgångstid och ett engångsvärde till en hash.
Personen godkänner det som visades för dem. Innan värden utför anropet kallar den på
`claimExecution` med den operation, version och indata som den tänker använda. Ändrad indata, en
ändrad driftsättning, ett godkännande som gått ut eller ett anrop som redan tagits i anspråk nekas.

**Ett godkänt anrop är en process** (kapitel 4). Att godkänna det startar en körning som den
person som godkände, som håller entiteten som anropets operation riktar sig mot tills den har
körts, och kör den operationen som dem, kontrollerad igen i det ögonblicket. När hållet tas
kontrolleras operationens nyckel på den entiteten för dem när de godkänner, så att godkänna en
skrivning som de inte själva kunde göra nekas direkt i stället för när den körs.

Det här är **ett enda anspråk på att utföra**, inte en transaktion som täcker något externt
verktyg. Om en värd kraschar efter anspråket och innan resultatet registreras kan modulen inte
bevisa om en extern effekt inträffade. Värdens integration måste ta hänsyn till den
felgränsen. Assistentens godkännande ger inte heller behörighet till en orelaterad app: ett
verktygs mål måste fortfarande auktorisera operationen som det tar emot.

Statusen spelar lika stor roll som designen. Modulen är publicerad på npm, och dess första
användare är plattformen själv: byggstudion håller varje tur i ett projekt i en assistenttråd, så
en tur som misslyckades, stoppades eller som ingen tittade på lämnar en post och inte en loggrad.
**Ingen demoapp sätter samman den än.** Skärmhalvan finns separat som `<sub-assistant>`
(kapitel 9), som ritar en konversation från vilken källa som helst med rätt form. Det finns än så
länge inga grenar, mänskliga deltagare, överlämning till support eller minne.
[The assistant reference](/engines/assistant/) (på engelska) beskriver det implementerade
kontraktet.

## En annan moduls tabeller är privata

Inte "snälla låt bli" – en lintad gräns med en granskningsbar nödutgång.

En publicerad moduls data nås genom dess exporterade funktioner i scopet. Den stabila ytan är
entitets-id:n, `EntityRef`s och händelsers nyttolaster. En app som behöver extra data på en
publicerad moduls entitet lägger till en **egen sidotabell nycklad på modulens id**, och aldrig
en kolumn uppströms.

Engångsöverlämningar vid utbrytning – en verklig migrering där data måste flyttas en gång –
använder ett uttryckligt block `boundary-lint-allow R5` … `boundary-lint-end R5`. Det är en
granskningsbar nödutgång snarare än en regel som saknas, och det är rätt form: regler utan
nödutgång växer fram kringgåenden som är värre än nödutgången.

## Publicerade modulers ytor utvecklas bara genom tillägg

Tre regler, och en av dem har tänder som överraskar folk.

**Nya indata till en operation är valfria, med standardvärden som bevarar beteendet.** Att lägga
till en obligatorisk indata är en brytande ändring för varje befintlig anropare.

**Behörighetsnycklar byter aldrig namn.** Ett namnbyte tar tyst bort befogenheten från alla som
hade den gamla nyckeln.

**Fält i skickade händelsers nyttolaster fryses när de har levererats.** Att byta namn, ta bort
eller byta typ innebär att `schemaVersion` höjs – och kapitel 5 förklarar varför en höjning är
en *ersättning* utan något fönster för dubbelskickning.

En publicerad modul tar inte heller med sig en egen kärna. Den körs *inuti* appens, så kärnan och
kontrakten är **peer-beroenden** för varje publicerad modul och koppling, med ett golv som
`>=0.213.0 <1.0.0`. Appen äger den enda kärnan, en utgåva av kärnan publicerar inte längre om
varje modul, och en spärr installerar varje golv från registret och typkontrollerar modulen mot
det, så golvet är ett påstående som kontrolleras.

### Spärren som gör ett brott rött

Det fanns ett anropsställe för varje publicerad modul som kompilatorn tidigare inte såg:
genereringsmallen. Den importerar dem, så den är ett verkligt anropsställe – och ingenting
kompilerade den, så en ändring som inte var ett tillägg kunde mergas, ges ut och nå
`npm create substrat` trasig.

Det är stängt nu. `tools/template-sync.mjs` materialiserar mallen i `packages/template-check`,
en medlem i arbetsytan med länkar av typen `workspace:*`, så `typecheck`, `test` och
`boundary-lint` når den utan något nytt kommando att komma ihåg. En publicerad moduls yta som
inte bara lägger till blir nu röd **i sin egen PR**, mot arbetsytan.

Det finns en andra, separat spärr – `pnpm lint:scaffold` – som kör samma generering mot det
**publicerade registret**, efter en utgåva och varje vecka, aldrig på en PR. Skillnaden är hela
poängen: mellan en merge som lägger till en yta och utgåvan som publicerar den ligger mallen
med rätta före npm. Att ligga före registret är godkänt på PR-spärren och ett befogat rött på
utgåvespärren.

## Halvan vid körning: tolka på vägen ut

En typkontrollerad skarv räcker inte, eftersom en app som kompilerades mot en moduls 0.3 och
*körs* mot dess 0.4 inte har någon kompilator i rummet.

Så ett värde som passerar en publicerad moduls skarv körs genom `.parse` med det schema som
modulen publicerar – på vägen **ut** såväl som in. Och en läsning namnger sina kolumner i stället
för att använda `SELECT *`, som skulle låsa den publicerade formen vid vad den fysiska tabellen
råkar innehålla.

Utan det här är felet inte ett kast. Det är ett fält som flyttats, läst som ett annat fält, som
visar **fel data på en skärm**. Tyst. Därför är tolkningen ovillkorlig, också vid massläsningar:
validering som bara körs i utveckling saknas precis där versionsskillnaden finns.

Två hjälpfunktioner i `@substrat-run/contracts` gör jobbet – `returns(schema, surface, value)`
och `columnsOf(schema)` – och en publicerad modul binder dem till sitt eget namn på en rad
(`engineSeam('engine-workorder')`). Varje publicerad modul är konverterad, var och en med en
`test/seam.test.ts` som flyttar dess tabeller under den och förväntar sig ett kast i stället för
fel data.

Halvan med `SELECT *` är mekanisk: boundary-lint **R8** slår till på en stjärnläsning var som
helst i en publicerad moduls kod, med samma granskningsbara undantagsblock för en
underhållsläsning vars rad aldrig lämnar modulen. Halvan med `returns()` är fortfarande
konvention – att bevisa att en export som returnerar rader tolkas kräver en typkontroll som
lintverktyget med avsikt inte har – så en ny publicerad modul förväntas göra den halvan själv.
Det sägs rakt ut i stället för att antydas.

## Deklarera, inte skriva

En app skriver allt mer sällan sitt manifest för hand. Den deklarerar entiteter, operationer och
behörigheter en gång i en typad modul, och manifestets entitetsfragment, behörighetslista,
händelselista och DDL **härleds** från den deklarationen.

Kompilatorn kontrollerar fogarna: en förälder som inte namnger någon entitet, en `entityIdFrom`
som inte namnger något utdatafält, en nyttolast som bär ett `erasable`-fält är kompileringsfel
i stället för överraskningar vid körning. `pnpm lint:model --check` spärrar den genererade
`model.json` på samma sätt som `lint:permissions` spärrar behörighetsytan.

Webbläsarklienten genereras från samma deklaration – entitetsgränssnitt, sökvägar, metoder,
begärandekroppar, den sidindelade länkvandringen. Det gör också worker-ingången (kapitel 3) och
händelsekontraktet, `asyncapi.json`, med ett nyttolastschema för varje meddelande som en app
skickar eller tar emot (kapitel 5). Det som förblir handskrivet bredvid dem är bara det som
modellen inte deklarerar: vilken principal ett anrop görs som, och det felkuvert som appen valde
i sin egen `app.onError`.

Plattformens bygge genererar om `model.json`, `openapi.json` och `PERMISSIONS.md` från källkoden
för den revision den bygger, och nekar utgåvan om någon av dem skiljer sig från den incheckade
filen med en byte. Så det som en granskare läste i pull requesten är det som driftsattes.

[The model](/concepts/model) (på engelska) är den berättelsen i sin helhet, och det är sidan att
läsa innan man bygger något.

---

**Nästa:** [Appar byggda av andra appar →](/sv/bok/08-apps-made-of-apps)
