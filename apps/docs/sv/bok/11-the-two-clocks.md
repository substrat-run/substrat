# 11. De två klockorna

Allt hittills har drivits av ett anrop. Det här kapitlet handlar om arbetet som ingen ber om: nya
försök, återkommande jobb, avstämning, bortrensning.

Det finns **två** bakgrundsklockor, de körs på olika ställen, de gör olika arbete, och referensen
beskriver dem på två sidor som aldrig står bredvid varandra. Att reda ut dem är det mesta av att
förstå hur Substrat beter sig när ingen tittar.

## Varför ett larm och inte en cron

Båda klockorna levereras som **larm** i Durable Objects. Tre skäl, och det första är avgörande:

**Ett skript i ett dispatch-namnrum får inga cron-jobb.** En driftad app som pushats in i Workers
for Platforms respekterar inte `triggers.crons`. Ett DO-larm är den enda timer som en sådan
driftsättning kan äga. Allt annat följer av att man behöver en mekanism som fungerar där.

**Ingen överlappning.** En cron slår till enligt ett schema oavsett om den förra körningen blev
klar, så två genomgångar överlappar så fort en drar ut på tiden. Här sätts nästa larm **först när
den aktuella genomgången har avslutats** – så intervallet är ett **mellanrum mellan genomgångar,
inte en takt**. En långsam genomgång fördröjer nästa i stället för att tävla med den.

**Ingen konfiguration.** Ett larm sätter sig självt från kod. Det finns ingen post i
`wrangler.toml` att glömma i en miljö och komma ihåg i en annan.

Det första skälet är också argumentets gräns, och det är värt att vara exakt om vilken klocka det
binder. Klocka ett körs inuti en dispatchad app, så larmet är den enda timer den har tillgång till
och det finns inget val att göra. Klocka två körs på plattformens egen driftsättning, som är en
vanlig worker och *kan* ha en cron – och det driftade kontrollplanet använder en, som startar samma
genomgång var femtonde minut. Så egenskapen ingen överlappning ovan tillhör larmet, inte
genomgången: på cron-vägen kan en lång genomgång fortfarande möta nästa tick, och det är
genomgången själv som måste tåla det.

Och slingan är byggd för att aldrig dö. En genomgång som kastar i sin helhet fångas ändå,
rapporteras ändå genom `onPass`, och larmet **sätts ändå igen** – alternativet är workerds egna nya
försök för larm, som skulle korta intervallet i stället för att behålla det.

Att sätta larmet är idempotent. `ensureArmed()` flyttar inte ett larm som redan är satt, så det är
säkert och billigt att anropa vid varje anrop, vilket är precis hur det hålls vid liv. Där en cron
*finns* gör det att peka `scheduled()` på `ensureArmed()` cron-jobbet till ett skyddsnät som
återställer ett förlorat larm, aldrig en andra sak som kör genomgångar.

## Klocka ett: scope-svepare

**Var:** inuti appens egen driftsättning, där dess moduler och dess scopes data finns.
**Singletonnamn:** `scope-sweeper`.
**Vad den håller:** en förteckning i sin egen lagring – `scope:<scopeId>` → `tenantId`.

Det här är klockan som en app inte klarar sig utan, och den som de flesta menar när de frågar
"vad försöker igen med min misslyckade leverans?".

En genomgång går igenom förteckningen, åtta scopes i taget som standard, och gör två saker per
scope:

**`drainDue(tenantId, scopeId)`** – drivrutinen för utförarens nya försök från kapitel 5. Det här
är utkorgens skyddsnät: kopplingsleveranser och utförareffekter som misslyckades och nu har
passerat sin `next_attempt_at`. Genomgången returnerar `attempted` / `delivered` / `retrying` /
`deadLettered` summerat över förteckningen.

**`runDueSchedules(...)`** – det återkommande arbete som en modul deklarerade i sitt manifest. Två
egenskaper gör det säkert att köra utan tillsyn:

- Det körs under en **systemaktör**. Skickade händelser läses som `{ system: '@your/module' }`,
  inte som den administratör som senast rörde datan. Att modellera ett nattligt jobb som en
  inloggad användare är just den tvätt av granskningsspåret som det här finns för att undvika.
- **`ctx.check` är fortfarande den enda spärren.** En schemaläggnings deklarerade behörigheter
  tilldelas modulens systemprincipal vid provisionering, så operationens egen `assertAllowed`
  avgörs på samma sätt som för vilken anropare som helst. En schemaläggning kan göra exakt det den
  deklarerade och inte mer. Modulens avstängningsbrytare, som personalen hanterar, är det
  varaktiga sättet att stoppa dess bakgrundsarbete i ett scope: schemaläggningar rapporteras som
  överhoppade, och kontroller med systembefogenhet nekar. En avstämning, ett lyft, en ny
  tilldelning eller en tillbakaspolning till en tidpunkt kan inte ångra brytaren. Att återställa
  den återställer bara den befogenhet den tog bort, och bevarar tidigare oberoende återkallelser.

`cadence` är ett **golv, inte ett löfte**: en schemaläggning startar inte oftare än
`everyMinutes`, och det är svepet som faktiskt kör den, så takter under svepets avrundas uppåt.

En svepare kan driva en sak till, **jobbkörningarna** i kapitel 4: varje genomgång för fram varje
körning som är förfallen med en begränsad genomgång. Den gör det bara när driftsättningen väljer
det med `runJobs`, så en app som startar jobb och inte har någon schemaläggning med `due: 'event'`
(nedan) kopplar in en egen svepare med det påslaget.

### Arbete som förfaller genom en händelse körs från scopets eget larm

En takt är en gissning om när arbete kan vara förfallet. Mycket av det orsakas av en händelse: en
rad i papperskorgen förfaller för rensning så många dagar efter att den slängdes som dess entitet
deklarerar, en ledighetsansökan blir inaktuell på sitt startdatum. Sådant arbete kan säga när det
förfaller, och då kör **scopets eget larm** det, utan någon svepare emellan.

- **Rensningar.** En slängd rads egen tid i papperskorgen plus den deklarerade horisonten är dess
  förfallodag, så en återställning avbryter den och en rad som slängts tidigare behöver ingenting
  göras.
- **En schemaläggning deklarerad med `due: 'event'`**, bredvid den `cadence` som fortfarande krävs.
  En operation skriver när den förfaller i sin egen transaktion, och varje körning rensar det
  datumet och skriver nästa:

  ```ts
  ctx.scheduleDue?.('absence/expire-stale', `${dayAfter(startDate)}T00:00:00.000Z`);
  ```

  Tills schemaläggningen har körts en gång i den formen avgör dess takt, så ingenting från tidigare
  behöver fyllas på i efterhand. Två publicerade moduler deklarerar det, frånvaromodulens utgång av
  inaktuella ansökningar och aviseringsmodulens sammanfattningar.
- **Jobbkörningar**, i ett scope som har minst en sådan schemaläggning.

Scopets larm sätts för den tidigaste förfallna raden, och det kör arbetet genom appens egen värd.
Sveparens genomgång kör sedan inget av det och sätter bara larmet igen, så en bit arbete körs aldrig
av båda. Den är fortfarande skyddsnätet, och den kör fortfarande schemaläggningar efter takt och
utförarens nya försök. Den driftade plattformen slår på det här för varje app som den laddar upp,
så en app får det vid sin nästa push; på den rena värden är det alternativet `purgeDue: 'event'`.

### Plattformen kan tillhandahålla sveparen

För en driftad version som deklarerar schemaläggningar tillhandahåller uppladdaren en svepare när
workern inte exporterar någon. Den lägger till klassen, bindningen och migreringen, och kör
genomgången på appens registrerade värd, med den värdens egna alternativ och kopplingar. Beslutet
sparas med versionen; lyft och återställning använder den registrerade kopplingen.

En app som exporterar en egen svepare behåller den, och en bindning som saknas nekas vid push. Den
tillhandahållna vägen är till för **deklarerade schemaläggningar**. En app som bara förlitar sig på
utförarens nya försök eller jobb som kan återupptas behöver fortfarande en egen svepare. Om en
äldre plattform saknar funktionen för en tillhandahållen svepare rapporterar CLI:t det före
uppladdningen.

### Förteckningen underhålls av rutterna, inte av en katalog

Sveparen räknar inte upp något. `/internal/provision` och `/internal/reconcile` anropar
`noteScope`, `/internal/delete-scope` anropar `forgetScope`.

Det är det som låter en **app utan kontrollplan** – en utan någon bindning till kontrollplanet alls
– ha återkommande arbete trots att den inte har någon katalog att läsa. Den känner till sina scopes
eftersom den har fått veta det.

Och larmet följer förteckningen: **det upphör när förteckningen är tom**, och `noteScope` startar
slingan igen när det första scopet kommer. En app utan scopes förbrukar inga larm.

## Klocka två: plattformens svepare

> **Målarkitekturen.** Den andra klockan håller på att avvecklas som det som gör arbetet. Varje fas
> i genomgången ska flytta till larmet hos det objekt som äger arbetet, och genomgången krymper
> till en kontroll av att ingenting blev kvar.
> [What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#10-the-platforms-own-data-at-scale)
> (på engelska).

**Var:** plattformens egen driftsättning.
**Vad som startar den:** endera utlösaren, över samma `runPlatformSweep`. Adaptern levererar
`definePlatformSweeperDO` – singleton `platform-sweeper`, samma larmslinga som klocka ett använder –
för en driftsättning som vill ha en. Det driftade kontrollplanet pekar i stället sin
`scheduled()`-hanterare direkt på genomgången, med en cron var femtonde minut.
**Vad den håller:** ingenting – den läser katalogen.

Det här är underhållsgenomgången för hela flottan. Huvudfaserna nedan registrerar var och en utfall
per enhet och **kliver över** fel i stället för att låta ett sänka genomgången. Varje arbetsenhet
lämnar också en varaktig post för **svepkörningen**, vilket är hur "den här schemaläggningen kördes
aldrig" blir ett synligt utlåtande i stället för en frånvaro (kapitel 12):

**1. Avstämning av migreringar.** Först, med avsikt. Tömningsfasen nedan väcker scopes, och att
vakna migrerar lat – så att köra den här efter skulle räkna varje misslyckat scopes försök två gånger
per genomgång. Den går igenom scopes som ligger efter den driftsatta fronten, försöker igen med
ökande väntan, och flaggar dem som fortsätter att misslyckas. Scopes som den lämnar i ett
misslyckat tillstånd **hoppas över av varje senare fas**: de stänger, så att röra dem skulle bara
kasta samma migreringsfel igen som brus.

**2. Tömning av utförare.** `drainDue` över varje aktivt scope – samma anrop som scope-sveparen gör,
här för driftsättningar som plattformen driver.

**3. Tömning av plattformsuppdrag.** Hämta och utför varje aktivt scopes väntande uppdrag från
kapitel 5. Injicerat, eftersom kärnan inte kan nå en apps DO – kontrollplanet tillhandahåller en
funktion som går över appens `/internal`-yta.

**4. Avstämning av provisionering.** Fasen som kapitel 10 beskrev: kör `/internal/reconcile` igen
på varje aktiv installation vars provisioneringskvitto ligger efter den version den nu serverar,
högst femtio per genomgång. Varje scope ber också om sin egen när det vaknar, en gång per version,
så den här fasen är skyddsnätet tills de två har setts stämma överens.

**5. Återkommande schemaläggningar.** För varje app som deklarerar dem, räkna upp levande scopes och
anropa varje förfallen operation. En fork eller en ögonblicksbild **hoppas över**, så att en
testkopia aldrig kör riktiga återkommande sidoeffekter. I en genomgång som kör både den här fasen
och fas 3 töms ett scope vars schemaläggningar just köade uppdrag en gång till direkt efter dem, så
att ett schemalagt utskick inte väntar ett helt intervall på att fas 3 ska komma runt igen. Ingen
driftad genomgång gör båda i dag. Kontrollplanets genomgång tömmer uppdrag, men dess värd kör inga
schemaläggningar. En driftad apps schemaläggningar körs på klocka ett, som knuffar igång samma
tömning per scope efter att dess genomgång köat uppdrag. En knuff som misslyckas lämnar
kontrollplanets nästa genomgång som skyddsnät.

**6. Förväntningar på färskhet.** Registrera ett utlåtande om händelsetyper som förväntades ha setts
nyligen – signalen "ingenting kördes", som annars är osynlig eftersom en frånvaro inte ger någon rad
någonstans.

**7. Skräpsamling av ögonblicksbilder.** Radera forkar som har gått ut. En förhandsversion med en
TTL försvinner här.

**8. Rensa bort scopes som varit arkiverade länge.** Se nedan.

**9. Rensa bort tenanter som passerat sin respitperiod.** Efter bortrensningen av scopes, så att en
tenants scopes är borta innan dess rad blir en gravsten.

**10. Tömning av händelser till sjön.** Skicka varje aktivt scopes otömda utkorgsrader till
händelsesänkan (nivå 2, kapitel 13), upp till 200 per scope och genomgång, och stämpla dem sedan som
tömda. Utan någon bunden sänka körs inte fasen och ingenting markeras. Att tömma kopierar
händelser; en tömd rad rensas från utkorgen först 90 dagar senare (kapitel 13). Ett aktivt scope vars
driftsättning visar sig inte ha det bedöms mot katalogen i stället för att läsas som "ingenting att
skicka", vilket är hur det tyst såg ut tidigare.

**11. Tömning och rensning av åtkomstloggen.** Skicka personalens åtkomstrader till varaktig
lagring, stämpla dem som tömda, och rensa sedan det som skickats. Genomgångens egna
bokföringsläsningar skriver **en** åtkomstrad per genomgång, inte en per läsning: en per läsning var
tillräckligt många rader för att föra den här tömningen över sin gräns vid ungefär tvåhundra
scopes. Sänkan måste vara **varaktig innan den svarar** – allt nedströms behandlar ett besvarat
utskick som bevis på att bevisningen överlever utanför katalogen, så en sänka som buffrar och
svarar tidigt gör en lagringspolicy till dataförlust.

Två nyare faser spelar roll för den här boken. **Leverans av händelser mellan appar** läser importer
och deras läspositioner som konsumenten håller, slår upp båda apparna och för över tillåtna exporter
(kapitel 8). Dess tillstånd syns per kant. En knuff från routern kör en avgränsad genomgång
tidigare; en knuff som uteblir lämnar det här svepet ansvarigt för framstegen.

**Kopplingssvep** körs sist, efter allt annat i genomgången, varje anslutning med sin egen budget
för tid och lästa byte. En anslutning vars svep genomgången dog inuti avvaktas med en växande
fördröjning i stället för att svepas igen direkt, och personalen kan pausa en anslutning.

**Lagringsmätaren** körs precis efter tömningarna, och tar stickprov på giltiga scope-databaser som
redan nåtts i den genomgången och på sparade scopes som inte serverar, inom sin budget. Den behåller
daterade mätningar och deras täckning, i stället för att visa en delsumma som en total (kapitel 14).
Underhållet rensar också begränsad telemetri och avslutar tysta Findings som inaktuella. De här
faserna är skilda från appens affärsschemaläggningar.

### Genomgången håller på att bli en kontroll

Mätt mot hundra tusen tenanter fallerar den här genomgången i en känd ordning: tömningen av
åtkomstloggen först (åtgärdad, fas 11 ovan), sin egen femtonminutersvägg vid ungefär tusen scopes,
och katalogens gräns för anrop efter det. Så varje fas håller på att flytta till objektet som äger
dess arbete, och genomgången lämnas att kontrollera att ingenting missades. Arbete som förfaller
genom en händelse, ovan, är den del som är påslagen. Resten är byggt och avslaget:

- **Ett scope väcker sig självt**: det ber om att dess plattformsuppdrag töms två sekunder efter
  den commit som köade dem, och skickar sina händelser till sjön inom fem minuter. Med det påslaget
  räddar genomgångens tömningar bara arbete som är äldre än en timme.
- **En anslutning sveper sig själv** från ett eget larm. Det pilottestas på en anslutning, och
  genomgången sveper alla andra.
- **Bortrensningar och städning av kopior** flyttar till ett larm som tenanten äger, med genomgången
  som kontrollerar överlämningen.

### Ett fel är en nyhet en gång, inte brus vid varje genomgång

Ett svep som körs var femtonde minut kan göra ett fastnat scope till tusentals identiska rapporter.
Ett fel i produktionen nådde 52 000 förekomster innan det här åtgärdades, eftersom ett scope vars
driftsättning aldrig kunde ta emot en livscykelleverans lämnade in ett nytt fel vid varje
genomgång.

Katalogen håller nu en rad per misslyckat scope. Det första felet försöks igen vid nästa genomgång,
och varje upprepning fördubblar väntan, upp till ett försök per dygn. Ett väntande scope lämnas
utanför genomgångarna med fasta gränser, så det tar inte längre en plats från scopes som kan göra
framsteg. En rad lämnas in bara för **nyheter**: det första felet mot ett givet kvitto och en given
driftsättning, eller ett fel som skiljer sig från det förra. En leverans som går fram, eller en
ändrad version, rensar den och försöker igen direkt.

Samma instinkt åtgärdade en bokföringsbugg i tömningen av uppdrag. Genomgångens andra tömning körde
om varje uppdrag som den första hade lämnat väntande, och båda räknades mot taket för försök, så ett
opålitligt uppdrag gavs upp efter ungefär tolv timmar i stället för ungefär ett dygn. Varje uppdrag
räknas nu en gång per genomgång.

## Bortrensning: den del som inte är automatisk

Det här är mekanismen som referensen nämner i en enda bisats, och den förtjänar utrymmet.

**Cloudflare skräpsamlar aldrig ett Durable Object.** Ett arkiverat scopes byte finns kvar för
alltid om inte något uttryckligen raderar dem. Det finns ingen städning på plattformsnivå att ärva,
och "vi arkiverade det" är inte samma mening som "det är borta".

Så plattformens svep kan göra det – och det är **valfritt**:

```ts
runPlatformSweep(host, {
  reapArchivedAfterDays: 90,   // UNSET ⇒ the phase is skipped entirely
  reapDeletingAfterDays: 30,   // same, for tenants
});
```

Utan värde körs inte fasen. Bortrensningen går inte att ångra, så en driftsättning måste **namnge en
lagringsperiod** innan svepet någonsin förstör något. Standard är att behålla byten och låta en
människa bestämma.

Tre detaljer som du kommer att möta i praktiken:

- Ett scope med **`archivedAt` satt till null** – arkiverat innan den kolumnen levererades – har
  ingen ålder som går att veta och rensas **aldrig** bort automatiskt. Det måste rensas bort för
  hand.
- `reapScope` kontrollerar statusen `archived` igen under skarven, så en rad som ändrats under den
  stänger där i stället för att rensas bort på inaktuell information.
- Bortrensningen för lagringsperioden **går förbi vakten för bundna värdnamn**. Den vakten finns för
  att stoppa ett interaktivt misstag per scope; en lagringspolicy för ett redan arkiverat scope är
  ett medvetet beslut, inte ett snedsteg.

Bortrensningen av tenanter bygger på samma skarv: för var och en av tenantens scopes som inte
rensats bort, arkivera vid behov, rensa sedan bort, och töm sedan tenantens rader med
personuppgifter och konfiguration i katalogen. Tenantens rad överlever som en **gravsten** –
granskningshistorik, och en förbrukad slug – och administratörsloggen behålls hel, eftersom den är
vittnet för regelefterlevnad och aldrig sveps bort.

Det som till slut är borta: lagringen. Det som finns kvar: faktumet att det fanns, vem som avslutade
det, och när.

## Node, för fullständighetens skull

Vid egen drift på Node finns inget av DO:na. En server anropar `startPlatformSweeper` vid start och
får samma genomgång med ett intervall. Arbetsenheten är identisk – `runPlatformSweep` är kärnkod som
inte har någon egen timer. Bara det som startar den skiljer sig.

Den uppdelningen är varför svepet över huvud taget går att testa: ett test anropar
`runPlatformSweep` direkt och kontrollerar rapporten, utan någon klocka inblandad.

## Att läsa resultatet

Båda sveparna returnerar en rapport i stället för att logga och glömma. `retrying` och
`deadLettered` är talen som en hälsoyta bör visa; `errors` är per enhet, så en misslyckad avstämning
av en koppling gömmer sig inte bakom en grön genomgång.

En anropare som struntar i dem lär sig ingenting, vilket är precis det felläge som den äldre tysta
tömningen hade, och det är därför rapporterna finns i den form de har. Nästa kapitel handlar om
läsningen.

---

**Nästa:** [Att se vad som hände →](/sv/bok/12-seeing-what-happened)
