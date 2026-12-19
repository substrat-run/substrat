# 10. En driftsättnings liv

En ändring committas. Det här kapitlet följer den från en laptop till ett scopes databas.

Beslutet som formar allt här är att **att ladda upp kod och att servera den är två handlingar, som
med avsikt inte är sammansmälta.**

## Push laddar upp en version. Den serverar ingenting.

```sh
substrat push
```

CLI:t samlar en ögonblicksbild av källkoden och skickar in den. Det laddar inte upp ett paket som
det byggt självt: **varje utgåva byggs av plattformen, från en sparad revision.** Byggstudion, ett
anslutet GitHub-kodförråd och CLI:t matar alla samma pipeline. Plattformen installerar revisionen i
en ny container som en användare utan privilegier, med `pnpm install --frozen-lockfile` (så en
`pnpm-lock.yaml` måste vara committad i källkodens rot) och tillfälliga inloggningsuppgifter till
kodförrådet, bygger den, registrerar ursprunget för både källkoden och verktygskedjan, och
registrerar en **oföränderlig version**: en `deploymentRef`, en behörighetshash, en
migreringshash. Lyft och återställning återanvänder det byggresultatet i stället för att bygga
igen. En inskickning som nekas för att byggaren är upptagen försöks igen med ökande väntan i flera
minuter i stället för att misslyckas direkt. En klient kan också be om att bygget tas emot och
besvaras senare, så att ingenting behöver hålla ett anrop öppet medan det körs; bygget rapporterar
då till GitHub som check runs. Ett projekt som ber om det får också sina egna skript för
`typecheck`, `test` och skiktreglerna körda i byggcontainern, och versionen registrerar vilka av dem
som gick igenom.

Bygget genererar också om `model.json`, `openapi.json` och `PERMISSIONS.md` från revisionens
källkod och **nekar utgåvan om någon av dem skiljer sig från den incheckade filen med en byte**,
och nekar en genererad worker-ingång som inte är vad den låsta generatorn renderar. Det som en
granskare läste i pull requesten är därför det som byggdes.

Det är allt. Ingenting serverar den nya koden. En push är billig och går att ångra – den lägger
till en rad i ett register. Skälet till uppdelningen är att "här är ett nytt bygge" och "kör det
här bygget mot riktiga data" är olika beslut, och ett misstag i det andra kostar mycket mer än ett
misstag i det första, och att smälta samman dem betyder att du bara någonsin kan fatta båda på en
gång.

Före uppladdningen kör CLI:t skiktreglerna på **källkodsträdet** – samma `boundary-lint` som
vaktar det här kodförrådet, nu levererad som ett paket – plus en förkontroll av behörigheter som
härleder din deklarerade yta och nekar en som har glidit isär. Båda körs före wranglers bygge,
eftersom ett nekande är värt mer efter en sekund än i slutet av ett bygge som ändå skulle ha
levererats trasigt.

Listan över saker som bedöms innan något lämnar maskinen har vuxit:

- **Dina migreringar spelas upp genom spärren mot dataförlust** som beskrivs nedan, med din apps
  egen låsta kärna, så en migrering som skulle förlora befintliga data nekas vid push i stället
  för vid lyft.
- **En roll eller tilldelning som bär en nyckel reserverad för plattformen** nekas (kapitel 6).
- **En Worker som importerar en inbyggd Node-modul som dess kompatibilitetsflaggor inte ger den**
  nekas, med importsökvägen i meddelandet. Ett sådant paket går igenom varje lokal kontroll och
  misslyckas sedan med att starta.
- **Kod som namnger en värd som `substrat.outbound` inte deklarerar** ger en varning, eftersom den
  annars skulle misslyckas som ett nekande från plattformen vid körning.
- **En kopplingshemlighet som inte har någonstans att ta vägen**, en utan `sentTo` eller med en
  värd utanför listan över utgående trafik, nekas (kapitel 5).
- **Varje containerpass som ett jobb deklarerar** paketeras in i utgåvan, med bara det som det
  använder (kapitel 4).

Kontrollplanet kontrollerar sedan bygget mot det du deklarerade. Din källkod har skickats in och
byggts vid det här laget. Kontrollplanet utvärderar det byggda paketet i en förseglad isolat, med
en tom miljö, ingen utgående trafik och ett tak för processortid, för att läsa de migreringar som
det registrerar. En push vars deklarerade migreringar skiljer sig från paketets nekas innan paketet
laddas upp till körmiljön och registreras som en version.

Två kontroller körs tidigare, när du skriver en ändring snarare än när du pushar den. `substrat
changeset` räknar ut semver-höjningen från diffen av appens incheckade artefakter. Att ta bort eller
snäva in något är major, att lägga till är minor, varje behörighetsändring är minst minor och
flaggas, och allt den inte kan rangordna är major. `substrat plan` renderar den konceptdiff som en
designgranskning bör läsa, och dess `--approve` nekar när modellen ändrades efter att personen
läste den. Båda gör ett omdöme som en agent fäller med säkerhet, och ofta fel, till en beräkning.

Pushen bär mer än kod. Den plattar ut det som varje modul **deklarerar**, inklusive de händelser
den skickar och konsumerar, dess schemaläggningar och dess förväntningar på färskhet, på versionens
manifest. Det är det som låter dashboarden senare rita deklarerat beteende mot observerat beteende
(kapitel 12). Den nekar också ett manifest som deklarerar en bindning i namnrymden `SUBSTRAT_*`,
eftersom plattformen injicerar namn där, som det versions-id som varje händelse stämplas med, och
en app får inte kunna skugga dem.

Den spärren är nyare än den låter, och glappet den stängde är värt att känna till. Innan den fanns
körde de mekaniska regler som den här boken har beskrivit **bara i det här kodförrådets CI**. En
app som utvecklades någon annanstans byggdes, laddades upp och släpptes in utan att ha
kontrollerats av något, vilket gjorde reglerna till råd för varje verklig kund – motsatsen till det
som påstods om dem. Lösningen har också en ärlig gräns: det här körs på byggarens egen maskin,
inte på plattformens sida över det uppladdade paketet, och `--skip-lint` finns. Flaggan säger högt
att pushen inte var spärrad, med resonemanget att en flagga som tyst försvagar en spärr blir
standard i någons CI.

## Godkännande: får den här koden köras här över huvud taget?

Innan en version kan lyftas måste den bli **godkänd**, och godkännandet avgörs **mekaniskt** av
sandlådekontraktet.

Paketet får bara deklarera sina egna varaktiga lager – en positiv tillåtelselista för bindningar.
Ingen `CONTROL_PLANE`. Ingen plattformshemlighet. Det körs inuti en isolat i Workers for Platforms,
hållen till kvoter. Uppfyll kontraktet så är ingenting annat ifrågasatt.

Tillåtelselistan utesluter med avsikt bindningar som har formen av utgående trafik (`send_email`,
`ai`, `browser`). **Att nå omvärlden är inte en bindning – det är en tilldelad förmåga.** En app
som behöver en *deklarerar en begäran* i sitt manifest (`substrat.sendsEmail`,
`substrat.usesModels`, `substrat.provisions`), och något utanför paketet slår på den. Begäran
förnyas vid varje push och ger ingenting av sig själv; ingen push kan sätta den flagga den behöver.

Det som kommer tillbaka skiljer sig mellan förmågor, och skillnaden är värd att känna till:

- **Ett relä**, för en förmåga som bärs av en inloggningsuppgift. E-post är referensen: appen gör
  POST till kontrollplanet – den enda worker som har en uppgift för utgående e-post – som skickar
  för dess räkning och kontrollerar tilldelningen igen vid varje anrop. Appen har ingen
  inloggningsuppgift och når ingen tredje part direkt.
- **En riktig bindning**, för modeller. `substrat.usesModels` besvaras med en `ai`-bindning som
  läggs till *efter* att kontrollen mot tillåtelselistan har körts på den deklarerade mängden, så
  en app kan fortfarande inte deklarera den åt sig själv – bara få en tilldelad. Den kräver båda
  halvorna: att plattformen alls är villig att binda, och att den här versionen har bett om det.

Vem som måste **gå i god** för en version beror på vem som kommer att utsättas för den:

- **En privat app** – du äger den, ingen annan kan installera den – blir **godkänd automatiskt**.
  Det finns ingen tredje part att skydda, så sandlådekontraktet är hela spärren. En anteckning om
  automatiskt godkännande registrerar att ingen människa gick i god, så att plattformen fortfarande
  kan skilja de två åt.
- **En listad app** – publicerad, så att *andra* tenanter kör den mot *sina* data – väcker en andra
  fråga som inget kontrakt kan besvara, och dess pushar hamnar som **väntande** på godkännande av
  personalen.

Den mänskliga spärren försvann inte; den flyttade till gränsen där den betyder något.
**Publicering är kontrollpunkten, inte varje push.**

## En kanal, som heter `prod`, och miljöer bredvid den

> **Målarkitekturen.** En app ska ha miljöer: produktion, som är det `prod` namnger i det här
> kapitlet, och namngivna miljöer som läggs till bredvid, var och en med egna scopes och data.
> [What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#9-versions-and-releases)
> (på engelska).

En app har exakt en kanal. Det finns ingen `dev` och ingen `staging`.

De fanns en gång och gick bara att skriva till – ingenting läste eller serverade dem någonsin.
Resonemanget är värt att behålla: en kanal namnger en *pekare på kod*, och ett oföränderligt
versions-id gör redan det. Det en verklig miljö utanför produktion behöver är inte en andra pekare
utan ett andra **scope med data**, vilket är en förhandsversion.

Ett lyft pekar om `prod` på en version. Det är en **ombindning, inte ett namnbyte**: samma scope,
samma data, som serverar ny kod.

Två saker som ett lyft alltid respekterar:

**Kontrollpunkten för ytan.** Ett lyft vars behörighets- eller migreringshash skiljer sig från det
som körs **nekas** tills diffen har bekräftats. Det här är samma disciplin med två kontrollpunkter
som kärnan tillämpar på moduler, tillämpad vid driftsättningsgränsen, med ägaren som människan vid
sin egen kontrollpunkt. Bekräftelsen är **bunden till granskningen som den besvarar**: den täcker
en bestämd uppsättning väntande migreringar och en behörighetsdiff, och en annan uppsättning
behöver en ny. Granskningen visar varje väntande migrerings deklarerade flyttar och kasseringar med
deras skäl, så att personen läser deklarationer i stället för versionsnummer, och för en app med
flera scopetyper namnger den de typer som varje migrering körs på. En driftsättning från CI kan
läsa samma granskning utan att lyfta, med `substrat promote --review-only`, som skriver ut diffarna
och den exakta kommandorad som ett lyft behöver.

**Ett namnbyte på en rättighet.** En version som byter namn på den rättighetsnyckel som dess
installationer tilldelades under skulle lämna varje installation strandad där tenanten bara har den
gamla nyckeln: var och en av dess operationer skulle svara `not_found` efter lyftet. Så som
standard nekas det lyftet innan något flyttas, och nekandet namnger de tilldelningar som löser det:
`substrat entitlements grant <key> --tenant <id>`, sedan `substrat scope provision` för varje
installation. Eftersom en byggare inte kan tilldela en annan tenants nyckel lyfter
`substrat promote … --ack-entitlement-change` ändå. Det är ett medvetet val att lämna de
installationerna strandade tills den nya nyckeln tilldelas dem, och det registreras med lyftets
övriga bekräftelser.

**Kanalens historik.** Varje lyft lägger till en rad: vad som gick live, vad det ersatte, vem som
gjorde det, exakt när. Den historiken är dashboardens väljare för återställning, och varje
tidsstämpel är ett ögonblick som en tillbakaspolning kan återställa data till.

### Miljöer

Dashboarden visar en app och dess installationer som ett objekt, och det objektet kan ha
**miljöer**. Produktion sparas aldrig: en app som körs i dag *är* sin produktionsmiljö, utan att
något skrivs och utan något för en ägare att göra. En namngiven miljö är en rad ovanpå en taggad,
låst förhandsversion, med sin egen bundna version och sitt eget värdnamn, och dashboardens växlare
listar den efter Production.

En miljö kan **servera en annan version från ett eget skript**:
`substrat environment serve <name> --version <id>` laddar upp den versionen på ett nytt skript och
flyttar miljöns data dit en gång, med lån och spärr, med rutten och pekaren omslagna i en enda
skrivning. Det är nödvändigt snarare än fiffigt: ett scopes Durable Object tillhör skriptet som
serverar det, så en miljö på en annan version än produktionen kan inte dela produktionens skript.
Kontrollpunkterna bedöms mot det som *den miljön* serverar, inte mot produktionen. En servering som
ändrar dess behörighets- eller migreringshash nekas innan något laddas upp, och nekandet skriver ut
diffarna och en granskningstoken. Den går igenom när den miljöns granskning har bekräftats: kör
serveringen igen med `--ack-permissions`, `--ack-migrations` eller båda, och `--review <token>`.
Produktionens bekräftelse räknas inte.

**En miljö orsakar inga yttre effekter om du inte ger den några.** Den ärver aldrig produktionens
anslutningar. `substrat environment effects <name> own-connections` låter den ansluta egna konton;
`none` håller den overksam. Det mesta av det en miljö sedan gör med sina egna anslutningar, sin
egen e-post, sina köade anrop in i samma miljö hos en annan app, sin egen datasjö, är byggt bakom
brytare som är avslagna.

`substrat environment rm <name>` tar bort namnet och lämnar förhandsversionen bakom sig, utom för en
miljö som serverar från ett eget skript: den behåller sitt namn, eftersom att ta bort det skulle
lämna förhandsversionen på ett skript som ingenting namnger.
`substrat environment rm <name> --delete-data` kontrollerar först varje skript som miljön har
serverat från, sitt eget och alla som den lämnat kvar åt en nyare huvudversion. Om ett annat scope,
en kopia eller en återställningspunkt fortfarande behöver något av dem nekas hela borttagningen
**innan någon data raderas**, med det som håller kvar den, och miljön behåller sitt namn, sin
förhandsversion och sina data; när det har lösts (en återställningspunkt går ut eller raderas), kör
kommandot igen. Annars raderar den förhandsversionen och dess data, oavsett om miljön har ett eget
skript eller inte, och sedan de skripten. Ett skript som fortfarande inte kan tas bort efter det,
till exempel för att lagring lämnats kvar, behålls och namnges i svaret. Inget av det går att ångra.

Allt som en app gör i dag är oförändrat: `substrat push`, `push --promote prod`, `promote` och
`preview create` tar de flaggor de tog tidigare, och ett anrop som inte namnger någon miljö betyder
produktion.

## På plats: egenskapen som allt annat beror på

En versionsuppdatering är **inte** en ombindning till ny, tom lagring. Ett lyft laddar upp paketet
igen på skriptet som serverar den huvudversionen (nedan); scopets Durable Object och dess SQLite
**ligger kvar**.

Vilket betyder:

- **Data följer med framåt.** Ingenting flyttas.
- **Migreringar körs framåt mot produktionsdata**, precis som migreringsmodellen alltid har antagit.
  Innan servering på plats fanns hade den mekanismen aldrig faktiskt körts i produktion.
- **Hemligheter överlever.**

Och migreringar körs inte i ett driftsättningssteg över hela flottan. Varje scope migrerar **när
det vaknar** – anropet `migrateAndRecord` från kapitel 3 – inuti sin egen serialiseringsdomän,
första gången någon rör det efter att versionen flyttats. Tusen scopes migrerar inte på en gång;
vart och ett migrerar när det används nästa gång, och ett scope som misslyckas med att migrera
stänger och serverar ingenting, vilket är det som hindrar det från att se friskt ut.

Det finns ingen uppgift för hela flottan om hur långt det har kommit. Plattformens svep har en fas
för avstämning av migreringar som väcker scopes bakom fronten och flaggar dem som fortsätter att
misslyckas, men den läser katalogen, och dit skriver bara en värd som själv kör appens moduler:
egen drift och lokal utveckling. En hostad app migrerar i sin egen driftsättning, så plattformen kan
inte säga vilka av dess scopes som ligger efter eller har misslyckats, och ingenting säger när det är
säkert att släppa en destruktiv uppföljning. Ett enskilt scope går att fråga: dess sida i konsolen och
`substrat scope status` jämför appens egen journal med listan som den körande versionen pushades med,
och namnger det som inte står som kört. De säger inte varför. Kapitel 11 handlar om svepet.

### En brytande ändring är en ny huvudversion

Inom en huvudversion följer en installation sin app: varje lyft serverar på plats och varje scope
på den migrerar. För en app som andra tenanter installerar kan en **brytande** ändring inte ta den
vägen, eftersom den skulle bryta installationer vars ägare aldrig valde den. Så en listad apps lyft
rangordnas av samma klassificerare som `substrat changeset` skriver med, över de `model.json`,
`openapi.json` och `PERMISSIONS.md` som varje version registrerade vid push. Ett lyft som
rangordnas som major, eller ett som klassificeraren inte alls kan rangordna, **nekas om inte dess
semver-major är större**. En privat apps lyft bedöms inte, och inte heller vad en app skickar och
tar emot, eftersom ingen version registrerar sin `asyncapi.json` än.

En ny huvudversion av en listad app serveras från **ett eget skript**, och skriptet som den ersätter
registreras som en tidigare huvudversion med ett slutdatum minst nittio dagar fram, som aldrig
flyttas tidigare. Dess installationer stannar precis där de är, och den kan fortfarande ta emot
utgåvor som bara lägger till med `substrat promote <slug> --version <id> --earlier-major <n>`. Nya
installationer föds på den nyaste huvudversionen. En installation på en tidigare ser ett meddelande
om utgåvan på sin flik Deployments, och flyttar när dess egen tenant väljer det: en export, en
återställning och ett omslag, öppet för personalen och för den tenanten och med avsikt **inte** för
utgivaren, som inte kan flytta någon annans installation. En app som aldrig har gett ut en
brytande ändring behåller sitt enda skript och ingenting flyttas. Vad som händer med en
installation som fortfarande ligger på en gammal huvudversion när dess slutdatum kommer är inte
bestämt än.

### Ett lyft reparerar sina egna installationer

Varje scope registrerar vilken version dess provisioneringskrok senast kördes mot. När ett scope
väl är bundet till en ny version – genom ett lyft eller en bindning per scope, aldrig genom bara en
uppladdning – ber scopet om sin avstämning nästa gång det vaknar, en gång per version, och
plattformen kör `/internal/reconcile` för det. Plattformens svep kör den fortfarande igen på varje
aktiv installation vars kvitto ligger efter, som skyddsnät. Att väcka de installationer som används
direkt efter ett lyft, innan en persons anrop gör det, är byggt och avslaget.

Så det som en ny utgåvas `onProvision` skapar når befintliga installationer också. Vilket är exakt
varför **den kroken måste vara idempotent**: den körs mer än en gång under ett scopes liv, och en
krok som antar att den bara körs vid provisionering kommer att göra fel första gången en utgåva
ändrar vad den skapar.

En version märks **code-only** eller **schema-change** vid publicering, så att du vet innan du
lyfter om schemat är inblandat.

### En migrering kan inte tyst förlora data

Modellplaneraren har alltid nekat en destruktiv *diff* när den genererar en migrering. Ingenting
bedömde tidigare vad **handskriven** SQL gör med rader som redan finns. En handskriven
`DROP TABLE`, en `DELETE`, eller en ombyggnad med skapa-kopiera-byt namn som glömde en kolumn kördes
okontrollerad mot ett scope med data.

Nu körs en kontroll inuti varje handskriven migrerings transaktion, på båda adaptrarna. **Den
mäter; den tolkar inte.** En migrering som bara består av `CREATE` och `ALTER TABLE … ADD` kostar
ingenting. Allt annat räknar varje modultabell före den första satsen och efter den sista: rader,
och varje kolumns värden per lagringsklass. Att räkna varje tabell i stället för de namngivna är
det som gör en trigger eller en kaskad synlig. För en tabell som hade rader nekar den att tabellen
försvinner eller krymper, att en kolumn som hade värden försvinner eller blir tommare, eller att
värden byter lagringsklass, vilket är en inskränkande typändring som när `'1.50'` blir `1`.

En förlust som du avser deklareras på migreringen, bredvid SQL:en:

```ts
{
  version: '0003-drop-legacy-notes',
  statements: ['DROP TABLE notes'],
  discards: { notes: 'superseded by entries; exported before this release' },
}
```

`discards` kräver ett skäl. `moves: { source: target }` är den andra deklarationen, och den
**verifieras genom räkning**: målet måste få, per lagringsklass, lika många värden som dess källor
hade, så en flytt som tappar värden nekas. Den jämför inte själva värdena, så en flytt som behåller
antalen och ändrar värdena går igenom. "Data" betyder rader som finns i den tabellen i det scopet.
En tom tabell får tas bort fritt, vilket gör ett utvecklingsscope billigt att forma om.

Om en lyft migrering nekas i ett scope rullas den tillbaka inuti sin egen transaktion och det
scopet stänger, som varje misslyckad migrering gör. Ett lyft flyttar en pekare och varje scope
migrerar när det vaknar, så det här händer ett scope i taget. Varje migrering committas för sig,
så migreringarna före den nekade i samma lyft förblir tillämpade; den nekade kördes aldrig, och de
data den skulle ha förlorat är intakta. Att lyfta tillbaka den tidigare versionen fungerar bara om
den versionen kan läsa det schema som de tidigare migreringarna lämnade. Två saker som en räkning
inte kan se sägs rakt ut i stället för att döljas: värden som skrivs om på plats med samma antal
och lagringsklass, och rader som ersätts av lika många andra rader.

### Migreringar behåller sin identitet och sina härledda skydd

En tillämpad migrering hålls till hashen av den SQL som faktiskt kördes. Att redigera den SQL:en
under samma migreringsidentitet stänger; skriv en ny migrering i stället. En handskriven
tabellombyggnad måste också bevara de kolumner som journalen säger finns. Migreringsgenomgången
återupprättar härledda vakter för arkiv och papperskorg, listindex och söktriggrar, eller nekar
migreringen inuti dess transaktion. En skapa-kopiera-byt namn kan inte i tysthet ta bort kärnans
upprätthållande.

## Förhandsversioner: en fork av datan, bunden till den nya versionen

Före ett lyft vars migreringar ändrats vill du se den nya versionen köras mot data med verklig
form utan att röra produktionen.

Substrat kan göra det eftersom scope-värdens kontrakt redan kör identisk modulkod på två adaptrar.
En **förhandsversion** är en **fork** av ett scopes data, bunden till den nya versionen, nåbar på en
egen URL.

Den styrande lagen är att **migreringar bara går framåt**. En ögonblicksbild tagen i dag, vid
produktionens front, bunden till dagens eller en senare version, rullar sina migreringar framåt på
kopian. Repetera, släng forken om den går sönder, och produktionen såg den aldrig.

Det omvända är ogiltigt: att peka *gammal* kod på *dagens* data över en schemaändring kan inte
fungera, eftersom du inte kan avköra en migrering. Så strategin för återställning är
**forka innan du lyfter** – ta en ögonblicksbild precis innan den nya versionen binds, så lämnar en
dålig version den föregående fortfarande körbar vid sin rätta front.

En förhandsversion eller fork är spärrad från utåtriktade sidoeffekter och återkommande
schemaläggningar. Förhandsversioners URL:er är inte publika: spärrad kod som körs mot data med
verklig form.

**Förhandsversioner skapas när du ber om en.** En fork faktureras per skriven rad, och varje kopierad
rad blir ungefär fem och en halv skrivna rader i målet; forkar för förhandsversioner visade sig
utgöra det mesta av plattformens datakostnad. Så det genererade arbetsflödet för driftsättning har
nu `previews: 'on-request'` som standard: en pull request får en länk **Build preview**, eller
etiketten `preview`, i stället för ett bygge vid varje push. `every-pr` behåller det gamla
beteendet, och ett kodförråd som ställdes in före ändringen behåller det också. En fork kan också
kopiera mindre: `--sample <n>` kopierar de *n* nyaste raderna i varje tabell och behåller deras
deklarerade föräldrar, och `--max-rows <n>` nekar, med antalet och de största tabellerna, en kopia
som skulle flytta mer. En ögonblicksbild som tagits före ett lyft går nu ut efter trettio dagar om
den inte är fäst.

**En kopia av vilken storlek som helst, även en upptagen.** En kopia brukade flytta ett scope som
ett värde, ett Durable Object-meddelande på högst 32 MiB, så ett scope i produktionsstorlek kunde
helt enkelt inte forkas. Nu svarar exporten några MiB i taget och målet mellanlagrar sidorna och
committar dem genom samma laddningsväg som en hel dump tar. Ett scope som fortsätter att ta emot
skrivningar medan det kopieras brukade nekas efter tre försök. Nu öppnar den första sidan en
uppfångning i källan, en logg över ändrade rader som hålls av triggrar, och kopian kommer ikapp
från den tills en sats kommer tillbaka som slutlig. Det ögonblicket är det som kopian är sann vid.
En uppfångning syns inte utifrån och går ut av sig själv om kopian stannar. En kopia över
storleksgränsen nekas före sin första sida.

**En förhandsversion som du kan logga in i.** En förhandsversion från ett rent rum, utan
produktionsdata, brukade inte ha någon inloggning alls. Nu kan en app namnge en exempelvärld,
`src/world.ts`, och placera den, personor inräknade, inuti en förhandsversion från ett rent rum.
Plattformen kör en liten OpenID-leverantör per förhandsversion, så en token som skapats för en
förhandsversion namnger en utfärdare som ingen annan förhandsversion litar på. Dess väljare svarar
bara någon som är inloggad i Substrat och som tillhör förhandsversionens team, och loggar varje
inloggning som persona med personen som gjorde den. En personas principal härleds från scopet och
dess subjekt, så den överlever en push som för med sig en tom identitetskatalog.

**En fork av produktionen bedöms som personen som ber om den.** Plattformen kontrollerar den
personen i appens eget scope innan något kopieras. De måste vara den registrerade ägaren, eller ha
varje roll som ägaren har där. En teamroll ger ingenting, eftersom "admin" inte är ett
plattformsbegrepp när varje app namnger sina egna roller. En inloggningsuppgift som inte namnger
någon, som en push-token för CI, behåller sin gamla regel, eftersom den redan kan pusha kod på själva
produktionsscopet.

Det finns en bredare regel under det här: **en kopia behåller historiken utan att köra om källans
arbete**. Att ladda en dump i ett annat scope-id tar bort källans fullmaktslänkar, avslutar kopierade
väntande uppdrag och jobb som misslyckade med ett skäl, och avslutar kopierade nya försök från
utförare. En markering för kopierade händelser hindrar att historiska händelser konsumeras eller
skickas till sjön igen. Att ladda en säkerhetskopia tillbaka i sitt ursprungliga scope är en
återkomst, som bevarar dess arbete. Okänt ursprung behandlas som en kopia.

Håll det isär från isoleringen av förhandsversioner. En vanlig kopia kan skapa nytt eget arbete;
det är klassificeringen som förhandsversion eller fork som spärrar utåtriktade effekter. En
delningslänk i källan blir aldrig befogenhet att öppna dess kopia.

## Att backa

Eftersom varje app är ett scope med sin egen databas är återhämtning en primitiv per tenant snarare
än en körbok för hela miljön. En tenants tillbakaspolning har en ren, avgränsad sprängradie.

**PITR-tillbakaspolning – backningen under de första timmarna.** Precis innan en uppgradering
migrerar bokmärker scopet ögonblicket (återställning till en tidpunkt i Durable Object, ungefär 30
dagars historik). Om ett lyft går fel spolar en granskad tillbakaspolning tillbaka det scopets data
till bokmärket, tidsbegränsat till ungefär 24 timmar om den inte tvingas. Det är en *destruktiv
återställning på plats* av ett DO – den motsatta spaken till en fork, som är en icke-destruktiv
kopia. Den spolar tillbaka hela databasen, så ett inaktuellt bokmärke nekas i stället för att
tyst hoppas över.

En vass kant, som sägs här eftersom den annars kommer att bita: **data och versionsbindning bor i
olika DO:n.** Att spola tillbaka *förbi en dålig migrering* betyder att också binda om versionen –
två samordnade tillbakaspolningar, utan atomicitet mellan dem.

**Säkerhetskopiering och återställning – den genomtänkta vägen.** `substrat scope restore` laddar
en säkerhetskopia i ett befintligt driftat scope och ersätter dess data: en hämtad `.sqlite`, en
lokal scope-fil eller en dump. Det här är den medvetna återhämtningen när en tidsbegränsad
tillbakaspolning inte är rätt verktyg.

Säkerhetskopior, återställningar, ögonblicksbilder och kopior flyttar nu alla en sida i taget, så
de fortsätter fungera när ett scope växer ur ett anrop. En återställning lägger också tillbaka varje
modultabells egna index och vaktande triggrar, som den tidigare tog bort. Katalogens egen
säkerhetskopia var fallet som betydde mest. Dess dump hade vuxit ur kontrollplanets minne, så under
två månader startade varje schemalagd säkerhetskopiering om katalogens objekt, fick det som pågick
att misslyckas, och sparade ingen kopia, och nästa genomgång försökte igen. Den är sidindelad nu.
Katalogen flyttar till samma primitiv som en apps scope har: personalen kan spola tillbaka ett
katalogobjekt till ett bokmärkt ögonblick i dag, och en inkrementell export av varje objekt som
ändrats är byggd bakom en brytare som är avslagen.

## Hela formen

Push skickar in källkod och plattformen bygger en version av den. Godkännandet frågar om den får
köras här, mekaniskt när du är den enda tenant som utsätts och med en människa när du listar den.
Ett lyft pekar den enda kanalen och serverar **på plats**, så data följer med framåt och migreringar
körs framåt mot dem, varje scope när det vaknar. En listad apps brytande ändring är en ny
huvudversion på ett eget skript, och en installation flyttar dit när dess tenant väljer det. En
namngiven miljö serverar en annan version bredvid produktionen, med egna data och inga effekter som
den inte har fått. Förhandsversioner repeterar en riskabel version mot en fork, när du ber om en.
PITR-tillbakaspolning och säkerhetskopiering/återställning är sättet att backa.

Personalens spärr ligger vid **publicering** – ögonblicket då andra tenanter kan köra din kod mot
sina data – och ingen annanstans i slingan.

---

**Nästa:** [De två klockorna →](/sv/bok/11-the-two-clocks)
