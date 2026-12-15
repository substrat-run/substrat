---
description: "De fyra granskningsvittnena (utkorg, nekanden, administratörslogg, åtkomstlogg), vad ett nekande får säga till vem, och hur händelser töms från varje scope till en Iceberg-tabell i R2."
---

# 13. Granskningsloggen och sjön

"Granskningslogg" är en fras för flera poster, som hålls på olika ställen, av olika kod, med olika
lagringstid. Att fråga vilken av dem som är *granskningsloggen* är hur en fråga om regelefterlevnad
får ett säkert men felaktigt svar. Så det här kapitlet namnger varje vittne och följer sedan det som
lämnar scopet: händelseströmmen, tömd in i en tabell som SQL kan fråga över hela flottan.

## Fyra vittnen, och vad vart och ett såg

| Post | Bor i | Skrivs av | Vittnar om | Sparas |
|---|---|---|---|---|
| **Utkorgen** | varje scope | kärnan, inuti operationens transaktion | varje *tillåten* ändring, med aktör, auktoriseringskedja, personifiering, delegering, operation, version och anropet den hörde till | 90 dagar efter att den tömts till sjön, sedan i sjön |
| **Nekandeloggen** | varje scope | kärnan, efter rollbacken | varje *upprätthållet nekande*: aktör, behörighet, nod, operation, personifiering, delegering, anrop | så länge scopet finns |
| **Administratörsloggen** | kontrollplanets katalog | varje granskat `HostAdmin`-verb | varje *privilegierad ändring*: vem som provisionerade, stängde av, tilldelade, godkände, spolade tillbaka, rensade bort, med före och efter | **sveps aldrig bort**, och den överlever en bortrensad tenant |
| **Åtkomstloggen** | katalogen, sedan R2 | varje läsning av personal eller på delegering | varje *titt*: vem som läste vad i vilken tenant, för vem, med hur många rader | töms till R2, rensas enligt lagringsperiod |

Leveransjournalen (kapitel 5) är en femte post, men den är driftmässig. Den säger vad som hände med
en händelse, inte vem som gjorde något.

Läs tabellen kolumnvis i stället för radvis, så täcker varje post ett glapp som de andra lämnar:

- Utkorgen kan inte se ett nekande, eftersom en nekad operation rullar tillbaka sina egna händelser.
  Det är därför nekanden skrivs separat, efter rollbacken.
- Ingen av posterna i scopet kan se en ändring som görs *på* scopet utifrån, som en avstängning, en
  rolltilldelning eller en tillbakaspolning. Administratörsloggen finns för det.
- Ingen av de tre registrerar en *läsning*. När någon i personalen eller dashboarden öppnar en
  tenants poster är åtkomstloggen det enda vittnet. Den namnger metoden, tenanten, scopet och
  parametrarna, så "vem tittade på den här kundens data" har ett svar. Ingenting i produkten visar
  det än. Det besvaras från katalogen eller från kopiorna i R2.

## Administratörsloggen, exakt

Varje rad har `actor`, `action`, `tenant_id`, `scope_id`, `vertical`, `before`, `after`,
`caused_by` och `at`. När en utförare skrev raden är `caused_by` händelsen som satte igång den
(kapitel 5), så en automatisk ändring länkar tillbaka till domänhändelsen bakom den.

Två egenskaper är värda att känna till exakt.

**Den sveps aldrig bort.** Tilldelningars ursprung och bokföringslagens lagringskrav beror båda på
den, så den har ingen TTL och ingen fas för lagringsperiod. Dess tillväxt hanteras genom att
*läsningar* begränsas: HTTP-ytan sidindelar, och en markör går igenom hela. När en tenant rensas
bort förstörs dess scopedata och personliga katalograder och dess rader i administratörsloggen
**behålls**. Posten om vad som gjordes med en tenant måste överleva tenanten.

**Raden committas med ändringen.** En granskad skrivning i katalogen skriver nu sitt tillstånd och
sin administratörsrad i en transaktion, på båda adaptrarna, så en nekad rad kan inte längre lämna
en ändring oregistrerad. Det brukade vara ett dokumenterat fönster: verbet committade, skrev sedan
sin rad, och en krasch mellan de två lämnade en ändring utan rad. En ändring som går in i ett scope
kan inte dela katalogens transaktion, så den skriver en rad för **avsikt** före ändringen i scopet
och en rad för **utfall** efter den, och en ändring som misslyckades halvvägs går att läsa i stället
för att saknas. Samma ordning har alltid varit regeln för de två verb där en saknad rad är det
skadliga halvtillståndet: en tillbakaspolning till en tidpunkt registrerar sin avsikt *innan* den
förstör något, och en personifieringssession loggas innan sessionen lämnas tillbaka.

I dashboarden är det här sidan **Audit**. Det är en teamsida snarare än en flik för en app, eftersom
vissa poster, som rolländringar och rättigheter, inte namnger någon app alls.

## Ett fels text stannar där den kom ifrån

En post till är ny, och den finns för att ett svar inte ska bli en läcka. Ett lyft, en
provisionering eller ett lageranrop kan misslyckas av ett skäl som kom från någon annanstans: en
annan tenants driftsättning, en objektlagring, en tjänst uppströms. Den texten brukade gå tillbaka i
svaret.

Nu får en begränsad anropare, som en tenants inloggningsuppgift eller byggaren, en fast mening och
en **referens** som svar. Texten går till plattformens egen loggrad och till en rad som bara
personalen ser under samma referens, så att en operatör kan hitta den utifrån vad anroparen än
citerar. Om en anropare är begränsad avgörs enbart av anropets principal, aldrig av en tenant eller
ett scope som anropet namnger. Referensen är alltid plattformens eget id. En uppströmstjänsts
spårhandtag sparas bara på personalens rad. Samma regel når journalen över plattformsuppdrag, som
håller inne en annan driftsättnings text från scopet som läser dess utfall.

Nekandet för rättigheter hade en tystare version av samma läcka. Dess detalj listade varje nyckel
som tenanten hade, vilket är namnen på dess andra appar, för vilken inloggad medlem som helst, i en
mening som appar gärna skriver ut på skärmen. Listan är borta ur svaret, och diagnosen flyttade till
en rad på serversidan nycklad på anrops-id:t.

## Åtkomstloggen: att titta är en handling

Varje läsning som kontrollplanet gör in i ett scope för någon annans räkning skriver en rad. Det
täcker läsningarna för historik, facetter, orsak, effekt och samma anrop från kapitel 12 och
sammanfattningen av nekanden. Det inkluderar dashboardens egna delegerade läsningar. En tenants
administratör som öppnar en post i sin egen app registreras, inte bara personal som gör det. En
delegerad läsning namnger nu också personen den gjordes för: dashboarden läser med sitt teams
inloggningsuppgift, som bär den inloggade personen, och en rad brukade bara namnge plattformens
tjänst. Rader som skrevs före den kolumnen läses som "inte registrerat", inte som ingen.
Plattformens egna bokföringsläsningar, de som dess genomgång gör för att utföra sitt jobb, skriver
**en** rad per genomgång i stället för en per läsning; en per läsning var det som först förde den här
loggen förbi vad genomgången kunde skicka.

Åtkomstloggen stannar inte i katalogen. Plattformens svep skickar i sin sista fas oskickade rader
till R2 som radavgränsad JSON, stämplar dem som tömda, och först då rensas de från katalogen.
Ordningen är hela designen. Sänkan måste vara varaktig innan den svarar, eftersom allt nedströms
behandlar ett besvarat utskick som bevis på att bevisningen finns utanför katalogen. En sänka som
buffrade och svarade tidigt skulle göra en lagringspolicy till dataförlust. Kopiorna i R2 rensas
bara om en lagringsperiod har konfigurerats.

Båda katalogloggarna går också till sjön, där ett kontrollplan har fått sjöns ström, vilket i
kodförrådet är produktion. Det som lämnar är en **projektion** som väljs per åtgärd och per
läsmetod: id:n, statusar, antal och liknande, aldrig fritext eller en kropp med före och efter.
Katalogen behåller hela raden. Att bara behålla ett nyligt fönster i katalogen och läsa äldre rader
från sjön är byggt för två driftmässiga datamängder och avslaget, och det gäller aldrig de här två
loggarna: en projicerad kopia är inte posten.

## Nivå 2: händelseströmmen lämnar scopet

Kapitel 2 gjorde ett byte: varje scope är sin egen databas, så ingen fråga korsar scopes. För
driftmässiga läsningar är det rätt byte. För historik är det en verklig kostnad. "Varje
fakturaunderlag som exporterades över alla tenanter förra kvartalet" borde inte vara tiotusen
läsningar och en sammanvikning.

Så plattformen håller tre nivåer av data:

1. **Driftmässig**: varje scopes egen SQLite. Levande, exakt, ett scope i taget.
2. **Exakt historik**: varje händelse från varje scope, i en tabell, som går att fråga med SQL.
3. **Telemetri**: stickprov på anropsdata (kapitel 12). Billig, ungefärlig, aldrig bevisning.

Nivå 2 är **sjön**.

### Hur en händelse hamnar där

```
_substrat_outbox (each scope)
  │  platform sweep, event-drain phase: read undrained → ship → stamp drained_at
  ▼
control-plane worker ── EventSink ──▶ Cloudflare Pipelines stream
                                          │  INSERT INTO sink SELECT * FROM stream
                                          ▼
                                 Iceberg table kernel.events, in R2 (Data Catalog)
```

Hopp för hopp:

**Tömningen är en fas i svepet.** Den körs efter bortrensningarna, före tömningen av åtkomstloggen,
över varje aktivt scope, upp till 200 händelser per scope och genomgång. Ett scope med fler
rapporterar sig som `incomplete` i stället för att slinga, och nästa genomgång fortsätter.
Kontrollplanet läser otömda rader över appens `/internal`-yta, skickar dem och stämplar dem som
tömda.

**Läs, skicka, stämpla är minst en gång, med avsikt.** Att stämpla före utskicket skulle förlora
händelser vid varje krasch däremellan. Att stämpla efter betyder att en krasch skickar igen, så
sjön kan innehålla samma händelse två gånger. Varje rad bär sitt händelse-id, vilket gör dubbletten
igenkännbar: **ta bort dubbletter på `id` innan du räknar något.**

**En rad som inte går att avkoda kliver man över, den skickas aldrig.** En sådan rad kan bara komma
från en återställd dump, eftersom kärnan skriver varje utkorgsrad. Tömningen lämnar den otömd och
skickar händelserna bakom den. Den skickas aldrig i en gissad form: sjön går bara att lägga till i,
så en felaktig rad gick inte att ta tillbaka. Kostnaden är en lucka: den händelsen saknas i sjön så
länge raden förblir oläslig. Svepet rapporterar de överhoppade id:na vid varje genomgång, och
händelsen finns kvar i scopet, där `readHistory` returnerar den med ett `decodeError`. Plattformen
kontrollerar varje händelse mot det publicerade schemat en gång till innan den skickas, så en app på
en äldre version, som inte kontrollerar sina egna, kan inte heller skicka in en felformad händelse
i sjön. En läsning tittar på högst tio gånger sin sats, så ett scope vars nästa par tusen rader
*alla* är oläsliga skickar ingenting förrän dumpen har reparerats, och rapporten säger det.

Ett scope kan också skicka sina egna händelser, inom fem minuter efter en commit, i stället för att
vänta på genomgången (kapitel 11). Det är byggt och avslaget, och med det påslaget räddar
genomgångens fas bara det som blev kvar.

**Tömningen kopierar först och släpper sedan.** En tömd händelse stannar i scopet i 90 dagar, så
`readHistory` och varje vy från kapitel 12 läser den fortfarande där. Efter det rensar svepet bort
den, så länge ingenting i scopet fortfarande behöver den: en konsument som inte har tagit den än
(eller gav upp den), en typ som en annan app importerar, en entitets nyaste händelse, som dess
version läses från, eller en typs nyaste händelse, som färskheten läser. Äldre historik tillhör
sjön, och det gör också varje vy från kapitel 12 bortom 90 dagar: en processkarta över ett rensat
scope ser en äldre entitet som funnen mitt i livet. En konsument som läggs till senare börjar från
det som scopet fortfarande har. En offlinespegel som fortsätter från före det rensade intervallet
uppmanas att synkronisera om i stället för att få en lucka.

**Schemat är genererat.** Sjöns kolumner härleds från utkorgens DDL av ett verktyg, och
`lint:lake-schema` fäller CI när de två inte stämmer överens. Så ett kuvertfält som läggs till i
kärnan kan inte tyst missa att nå sjön. Pipelinens SQL är `SELECT *` av samma skäl: en post vars
jobb är fullständighet ska släppa igenom ett nytt fält eller misslyckas högljutt, inte tappa det
utan ett ord.

```
id, type, schema_version, occurred_at,
tenant_id, scope_id, actor, entity_type, entity_id, pii_class,
subject_id?, payload?, authorization?, impersonation?,
operation?, version?, caused_by?, invocation_id?,
bytes
```

`drained_at` skickas inte, eftersom det är ett faktum om scopet, inte om händelsen. `bytes` läggs
till av den som skickar och är radens serialiserade storlek. Kapitel 14 förklarar varför den
kolumnen finns.

**Filer rullas efter storlek eller tid**: parquet med zstd, högst 100 MB eller 300 sekunder,
beroende på vad som kommer först. Vid verkliga volymer i utkorgen vinner alltid timern, så historiken
når sjön ungefär fem minuter efter att tömningen skickat den. Själva svepet körs var femtonde minut.
Färskhet är nivå 1:s jobb.

### Att bygga om den

En tabell i sjön kan behöva skapas om, till exempel efter en schemaändring. Utkorgen behåller en
tömd händelse i 90 dagar, så en ombyggnad kan nå så långt tillbaka från scopen själva. Äldre
historik måste komma från den gamla tabellen eller en annan kopia innan den tabellen tas bort.
**Redrain** rensar tömningsstämpeln på sparade händelser som stämplats före ett givet ögonblick, så
att nästa svep skickar dem igen. Det är ett granskat administratörsverb som bara personalen har, och
skriptet som driver det arbetar med ett scope i taget i begränsade satser. Samma verb kan också bara
räkna ett fönster – hur många rader en ny tömning skulle öppna igen, utan att öppna någon av dem –
vilket är det som skriptets torrkörning rapporterar innan någon förbinder sig till omsändningen.

Att provisionera sjön är med avsikt **inte** automatiserat i CI. Skriptet som deklarerar hinken,
tabellen, strömmen, sänkan och pipelinen körs som operatörens egen `wrangler login`, kontrollerar
den levande konfigurationen mot glidning, och vägrar skapa om en tabell som har ögonblicksbilder om
inte operatören namnger exakt den tabellen som den vars historik de kastar.

## Att fråga den: R2 SQL

Tabellen är Iceberg i R2, så R2 SQL läser den direkt. Här är frågan som plattformen använder för att
mäta händelsevolym per tenant, med dubbletter borttagna först:

```sql
SELECT tenant_id, SUM(bytes) FROM (
  SELECT DISTINCT tenant_id, id, bytes FROM kernel.events
) GROUP BY tenant_id
```

Samma form besvarar granskningsfrågor som inget enskilt scope kan: varje händelse som en viss aktör
producerade över varje tenant, varje ändring som gjordes under personifiering under en månad, eller
varje anrop från en version som senare visade sig vara felaktig.

Här är det som **inte är byggt**, sagt där du annars skulle anta att det var det:

- **En gateway finns, och den är avslagen.** `GET /tenants/:tenantId/lake/events` på
  kontrollplanet läser en tenants händelser, nyaste först, filtrerade efter scope, typ, entitet,
  aktör, operation, version, personifiering och tidsfönster. Tenanten kommer bara från sökvägen:
  filtren har inget tenantfält och okända nycklar nekas, gatewayen skriver
  `tenant_id = '<that tenant>'` som första villkor i varje fråga och bygger SQL:en själv från en
  sluten lista med kolumner, och ett svar som innehåller någon rad från en annan tenant nekas i sin
  helhet. Den returnerar bara kuvertet: ingen nyttolast, inget subjekt, ingen auktoriseringskedja
  och ingen personifieringspost, på grund av nästa punkt. Varje läsning skriver en rad i
  åtkomstloggen innan något returneras. Personalen kan läsa vilken tenant som helst. Ett team kan
  läsa sin egen, genom dashboardens `GET /api/teams/:team/lake/events`, om personen som frågar har
  `dashboard:read-event-lake` (ägare och administratörer). Ett teams läsning måste ange ett
  `since`, och dess fönster får spänna över högst 31 dagar, eftersom sjön är en tabell för varje
  tenant och bara ett tidsfönster snävar in vad en fråga skannar. Den svarar 501 (dashboarden säger
  `available: false`) tills en operatör konfigurerar den: dess R2 SQL-klient har ännu inte körts mot
  den riktiga sjön, och dashboarden har ingen skärm för den än. Tills den slås på frågas sjön, som
  tidigare, av den som har läsbehörighet till hinken, vilket betyder operatörer.
- **Radering når sjön bara för förseglade rader.** Om inte kontrollplanets brytare
  `LAKE_PAYLOAD_SEAL` är `off` förseglar tömningen varje nyttolast som bär personuppgifter under
  dess subjekts egen nyckel på vägen ut, på samma sätt som en säkerhetskopia förseglas. Nyckeln bor
  i katalogen och en radering förstör den, så sjöns kopia kan inte längre öppnas. En händelse om ett
  subjekt som redan är raderat skickas utan nyttolast. Försegling är standard, och ett kontrollplan
  utan sin omslagsnyckel håller tillbaka sin sjö i stället för att skicka i klartext. Rader som
  skickats i klartext, innan försegling ställdes in eller med brytaren `off`, har sina nyttolaster
  oförseglade: **ett raderat subjekts nyttolaster i de raderna överlever i nivå 2**, och en
  driftsättning som tömmer till en sjö måste ta hänsyn till det. Det gäller också en händelse som
  klassats som att den inte bär några personuppgifter, som skickas som den är. Bara nyttolasten
  förseglas; `subject_id` och de andra id:na förblir läsbara.
- **Ingen lagringspolicy för sjön** är konfigurerad. Utgång av ögonblicksbilder och kompaktering
  följer katalogens standard.

## Vad en app har om en person

Radering besvarar "glöm mig". Dess motsvarighet, en registrerads rätt till tillgång, besvarar "vad
har ni om mig", och dashboarden kör den: ett teams ägare eller administratör, som har
`dashboard:subject-access`, öppnar **Personal data** i en apps flik Data, anger personens id, en
referens på en rad som inte är deras namn, och bekräftar deras identitet. Tillbaka kommer ett
JSON-paket och en fristående sida utan skript.

Läsningen går **genom samma plan som raderingen använder**, och ett kontraktstest läser ett subjekt
och raderar sedan samma subjekt och håller de två antalen mot varandra, så det som tillgången visar
är det som raderingen skulle nå. Varje utkorgshändelse som är nycklad på personen tas med, liksom
hela raden för varje entitet som deklarerats `blank` eller `delete`. En entitet med anpassad radering
*namnges* som inte nådd, eftersom radering når den bara genom en krok som skriver. Andra personer i
paketet maskeras med ett salt som är nytt för varje paket, och paketet säger vad det saknar:
mottagare läses som `not-available` i stället för en tom lista. Ett scope med ett plattformslager
nekas, med bindningen namngiven, tills ett lager kan besvara frågan; ett subjekt som är för stort för
femtio sidor nekas i stället för att trunkeras. Varje begäran är en rad i administratörsloggen med
antal och referensen, aldrig innehållet.

## Radering når modulens egna tabeller

Att ett granskningskuvert överlever en radering betyder inte att en persons uppgifter ska överleva i
appens rader. Entiteter deklarerar nu sin koppling till subjekt och sitt raderingsläge: töm de
raderbara fälten, radera raden, eller använd modulens synkrona krok `onSubjectErased` för
domänspecifik städning. Kroken kan bara nå den modulens deklarerade modelltabeller. Registreringen
nekar en raderingsdeklaration som saknas, eller anpassad radering utan krok.

Båda adaptrarna kör den här städningen av modulen och maskeringen i ryggraden i en transaktion. Det
stänger det tidigare glappet där radering av ett subjekt städade kärnans poster men lämnade appens
kundrad orörd. E-post som väntar och är kopplad till subjektet avbryts också. Deklarationen måste
fortfarande identifiera subjektet korrekt; den kan inte upptäcka personuppgifter som gömts i ett
okopplat fritextfält eller i en annan apps härledda kopia. Sjöns begränsning ovan är fortfarande en
separat gräns.

En raderingsbegäran sprids också till varje **lager** som ett scope är anslutet till (kapitel 2), och
är spärrad mot att ett lager kopplas in mitt under raderingen. En bindning som en app sedan har
släppt förblir nåbar från varje version som deklarerade den, vilket är det som gör spridningen
fullständig snarare än ett försök efter bästa förmåga.

Den når också förbi appen. Att radera en person i den app som är **huvudappen för personerna**
(kapitel 8) ber varje app som beror på den, i den tenanten, att ta bort personens inloggnings- och
platsrader, rollerna som placerats åt dem och deras kopia av profilen. Kvittot namnger varje
beroende app och vad den svarade, och en som inte svarar hålls som utestående och tillfrågas igen
tills den svarar. Och ett meddelande om personen som leveransmäklaren (kapitel 5) fortfarande håller
raderas med dem.

## Exporter

En tenants data kan exporteras i sin helhet: varje scopes dump, plus katalograder och, i omaskerat
läge, tenantens poster i administratörsloggen. Det är portabilitetsexporten. Den är en rutt för
personalen i dag, inte en självbetjäning.

## Nekanden stannar hemma

Nekandeloggen har en kolumn `drained_at` och ingen tömning. Nekanden stannar i sitt scope. De går
att läsa per scope, sammanfattas per operation i dashboardens flödesvy (kapitel 12), och listas i
konsolens panel per scope, men de når inte sjön. En fråga om "vad som nekades" över hela flottan är
fortfarande en sammanvikning över scopes.

---

**Nästa:** [Mätning och fakturering →](/sv/bok/14-metering-and-billing)
