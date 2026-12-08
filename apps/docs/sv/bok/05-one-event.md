# 5. En händelses liv

Det här är kapitlet som referensen verkligen saknar. Varje fakta i det finns publicerat
någonstans – [Events & audit](/concepts/events) har semantiken, adaptersidorna har
maskineriet, [Modules & the manifest](/concepts/modules) har deklarationerna, alla på engelska
– men ingen sida går igenom hela slingan, så här är den, från `ctx.emit` till konsumentens
commit, med alla sätt den kan gå fel på.

## Att skicka är att skriva, inte att sända

```ts
ctx.emit({
  type: 'workorder.completed',
  entity: { entityType: 'workorder', entityId: id },
  piiClass: 'none',
  payload: { id, lines, total },
});
```

Ingenting sänds. `emit` skriver en rad i `_substrat_outbox`, **inne i operationens
transaktion**, och returnerar.

Det är hela designens grund. Händelsen och domänskrivningen committas tillsammans eller inte
alls. Det finns inget ögonblick då raden finns och händelsen inte gör det, och inget då en
händelse meddelar en rad som rullades tillbaka. Ingen tvåfas-commit, ingen samordnare, inget
avstämningsjobb som letar upp skillnaderna – eftersom skillnaden inte går att uttrycka.

Kuvertet stämplas av kärnan. Modulen står för fyra saker (typ, entitet, PII-klass,
nyttolast); kärnan står för id:t (en ULID, som växer monotont, så `ORDER BY id` är
skapandeordningen), ögonblicket – *operationens* ögonblick, så varje händelse som en
operation skickar bär exakt samma – tenanten, scopet, aktören, auktoriseringskedjan,
personifieringssessionen om det fanns en, operationens namn och den version som den kod som
skickade händelsen var driftsatt som.

### Fylliga nyttolaster, och varför

En konsument får aldrig behöva läsa över en modulgräns för att förstå en händelse. Därför bär
nyttolasten allt: de debiterbara raderna, priserna, summorna – inte ett id att slå upp.

Konsumenten tar därför en **ögonblicksbild** i stället för att göra en join, och priserna fryses
i det ögonblick då händelsen inträffade. Det är precis vad en faktura vill ha, och det slutar
vara en stilfråga i samma stund som du ser alternativet: en konsument som läser tillbaka i
producentens tabeller är en konsument som går sönder när producentens schema ändras, och som
läser *dagens* pris för *förra månadens* arbete.

Och konsumenten validerar med **sin egen Zod-tolkning**, aldrig med producentens typer. Att
importera en producents typ skulle göra kontraktet till en koppling vid kompilering; att tolka
nyttolasten gör det till ett kontrakt vid körning, och det är den enda sortens kontrakt som
överlever att två moduler har olika versioner.

### PII-klassning är obligatorisk

`piiClass` deklareras, den har inget standardvärde. Det är det som gör radering till en fråga i
stället för en granskning: när någon begär att bli raderad är det de nyttolaster som klassen
pekar ut som ska tömmas, och kuvertet – vem som gjorde vad, och när – finns kvar, eftersom
kuvertet är posten som visar att regler följts.

## Efter commit: konsumentslingan

Transaktionen committas. Direkt efteråt, fortfarande i samma anrop, tömmer scopet sin utkorg:

```ts
// scope-do.ts, the tail of invoke()
if (!replayed) await this.dispatch(tenantId, scopeId);
```

`dispatch` är liten nog att beskriva exakt. Den kör **upp till 50 varv**. Varje varv går igenom
varje registrerad modul, och för var och en av modulens konsumenter väljer den utkorgens rader
av matchande typ som **saknar rad i `_substrat_deliveries`** för paret `(event, module)`, äldst
först.

För varje sådan händelse:

```ts
await this.ctx.storage.transaction(async () => {
  const ctx = this.operationContext(systemPrincipal, tenantId, scopeId, { system: mod.id });
  await consumer.handler(ctx, event);
  this.sql.exec(
    `INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at)
     VALUES (?, ?, ?)`,
    event.id, mod.id, new Date().toISOString(),
  );
});
```

Tre saker bär upp det här.

**Varje leverans är en egen transaktion.** Konsumentens skrivningar och journalraden som
markerar leveransen committas tillsammans. En krasch mellan att hanteraren blir klar och att
journalen skrivs kan alltså inte finnas – antingen hände båda eller ingen av dem. Leveransen
sker exakt en gång i förhållande till journalen, och minst en gång i förhållande till
omvärlden.

**Konsumenten körs som en systemaktör.** Dess kontext bär `{ system: '@substrat-run/engine-invoicing' }`,
och det är vad granskningsspåret visar för allt den skriver. I alla andra avseenden är det en
vanlig operation i scopet – samma `ctx`, samma regler, samma transaktionssemantik, samma
oförmåga att nå ett annat scope.

**Slingan går flera varv eftersom konsumenter skickar händelser.** En konsuments egen
`ctx.emit` skriver ytterligare en rad i utkorgen, som nästa varv plockar upp. Femtio varv är
gränsen för kedjereaktioner, och slingan avslutas så fort ett varv inte levererar något. En
händelse som skickas på det sättet registrerar **`causedBy`**, id:t för den händelse vars
leverans skickade den. Den ärver också det ursprungliga anropets **anrops-id**, eftersom
tömningen är en del av samma anrop. Kapitel 12 går igenom båda länkarna.

**Allt detta sker inom scopets tur.** Tömningen körs efter commit, men innan kön släpper in
nästa operation. En långsam konsument fördröjer därför nästa operation på sitt eget scope
(kapitel 4), och inget annat scope.

### När en konsument kastar ett fel

Det här är delen som är värd att läsa två gånger, eftersom den inte är vad de flesta köliknande
system gör.

```ts
} catch (err) {
  // Dead-letter (v0): journal the failure so one poison event
  // can't wedge the loop. Written outside the rolled-back txn.
  this.sql.exec(
    `INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, error)
     VALUES (?, ?, ?, ?)`,
    event.id, mod.id, new Date().toISOString(), String(err),
  );
}
```

Konsumentens transaktion rullas tillbaka – ingen av dess skrivningar finns kvar – och en
journalrad skrivs **med felet**, utanför den återrullade transaktionen, så att den finns kvar.

**Konsumenter i scopet försöker inte igen.** Ett misslyckande är slutgiltigt för paret
`(event, consumer)`. Nästa varvs fråga utesluter händelsen, eftersom det nu finns en
leveransrad, så slingan kan inte fastna på en giftig händelse, och misslyckandet är ett bevis i
stället för något som tyst försvinner.

Det är ett avsiktligt val i v0, och koden säger det. Det är rätt standard för en konsument som
är ren logik i scopet – en sådan konsument misslyckas på grund av ett fel i koden eller dålig
data, och att försöka igen med ett fel fem gånger ger fem identiska misslyckanden och en
fördröjning. Det är fel standard om du väntade dig kösemantik, så: **en konsument i scopet som
misslyckats behöver en människa eller en omkörning, inte en väntan.**

Effekter som verkligen behöver nya försök är inte konsumenter i scopet. De är utförare, och de
fungerar annorlunda.

### Ordning

Garanterad inom ett par `(scope, module)`, och inte mellan paren. Inom ett par betyder
`ORDER BY o.id` på en monotont växande ULID att ordningen är skapandeordningen.

## Skarven mot omvärlden: utförare

Vissa effekter stannar inte i scopet. Att lägga till någon i en organisation skriver tillstånd i
katalogen för hela tenanten, utanför varje enskilt scopes transaktion. Att skicka e-post lämnar
huset helt. En konsument kan inte göra någotdera, eftersom en konsument körs *inne i* scopet och
bara kan röra det scopets data.

Därför **ber** en modul, och en **utförare** genomför:

```
module (in-scope)                        executor (out-of-band)
  ctx.emit('member.add-requested')  ──▶    admin.addMember(...)
  commits WITH the domain write            writes the audit row
```

```ts
host.registerExecutor('member-adder', 'member.add-requested', async (admin, event) => {
  // receives HostAdmin, not ctx — it acts with platform authority,
  // which is exactly what module code must never hold
});
```

Varför inte skriva direkt från modulen? Därför att det vore en skrivning till en annan databas
inne i en scopetransaktion: två oberoende commits, ingen samordnare, och ett föräldralöst
medlemskap om scopet rullas tillbaka efter att skrivningen i katalogen gått igenom.

Händelsen har ingen sådan risk, eftersom den kommer in i utkorgen i **samma transaktion** som
domänskrivningen. En rollback lämnar ingen händelse och därmed inget att genomföra.

### Vem som registrerar utförare i praktiken

Exemplet med medlemskap ovan är skolexemplet, och det finns i kontraktssviten. I den körande
plattformen är den utförare du faktiskt möter en **koppling**: en utförare som också får
nycklar och utgående trafik till en enda leverantör. En koppling för e-signering är referensen,
registrerad mot den händelse som ett protokoll skickar när det begär underskrifter.

Var den körs beror på värden, och skillnaden spelar roll:

- **Egendriftat, eller med en bindning till kontrollplanet**, kör värden kopplingen hos
  samordnaren, med policyn för nya försök nedan.
- **En driftad app utan egna befogenheter har inga nycklar att lämna till någon.** Den
  deklarerar kopplingen bara som en routningspost, och värden gör om varje leverans som är
  aktuell till ett **plattformsuppdrag** `connector:<provider>` (se nedan). Kontrollplanet, som
  håller nycklarna, kör kopplingen när det tömmer det uppdraget.

En tredje sorts koppling prenumererar inte på någon händelse. En integration för bokföring
eller planering som *hämtar* data körs som en svepare inne i plattformssvepet (kapitel 11),
enligt en schemaläggning. Bakom en brytare som är avstängd som standard körs en anslutnings svep
i stället från anslutningens eget larm, och genomgången kontrollerar bara att det skedde.

### Ett anropskontrakt

Varje koppling som plattformen levererar, från företagsregistret och e-signering till
bokföring, planering, e-post och filer, två butiksplattformar, betalningar, en kalender och
inkommande e-post, talar nu **ett anropskontrakt**. Var och en får en anslutning per anrop,
öppnad av plattformen, och får aldrig plattformens administration eller något annat scope. Det
den kan bli ombedd att göra är en kort lista med namngivna roller: binda, svepa, stämma av,
skicka, prova och läsa sin aktivitet. Driftsättningens konfiguration följer med i anropet i
stället för att läsas från värden. De körs fortfarande i plattformens egen process, så inget de
gör har ändrats, och kontraktet är det som gör att en av dem kan köras någon annanstans senare:
en av dem provkörs som ett eget skript, bakom en flagga, bara i testmiljön.

Två delar av kontraktet är värda att känna till om du skriver en egen koppling. **Ett
misslyckande säger vem som vägrade.** Ett misslyckat svar bär en HTTP-status och ett ursprung,
plattformen, leverantören eller okänt, och det är vad tömningen behöver för att avgöra om en
leverans är slutgiltig. För en koppling som en app definierar agerar tömningen på det bara
bakom en brytare som är avstängd, och den tar aldrig en apps ord för att plattformen vägrade.
**Nycklar anger vart de får skickas.** I en koppling som en app definierar deklarerar varje
hemligt fält `sentTo` med sina värdar, och `substrat push` vägrar en hemlighet utan `sentTo`,
eller med en värd som versionens lista över utgående trafik inte täcker. Kopplingen får en
`fetch` som vägrar skicka det värdet någon annanstans, där varje steg i en omdirigering bedöms
för sig. Att lägga in nycklarna vid hoppet för utgående trafik, så att appens kod aldrig ser dem
alls, är byggt och avstängt.

### Vem som deklarerar en anslutning, och var dess kod körs

En koppling är kod och en anslutning är tenantens nycklar. Fem saker avgör hur de två möter en
app, och var och en är en deklaration, inte någons goda vilja.

**En anslutning landar genom en deklaration.** Ett företag som godkände en anslutningslänk
fick tidigare ingenting: anslutningen hade ingen behörighetsnyckel, ingenting band den, och
svepet sa `ok` ändå. Nu deklarerar ett modulmanifest hur en leverantörs anslutningar landar:
operationen som ska anropas och nyckeln som ska tilldelas. Kopplingsgenomgången placerar den,
eftersom genomgången är den enda klocka som ser en anslutning komma dagar efter en
driftsättning. Samtycket ger inte nyckeln. Det gör den körande versionens deklaration, så den
lyfts in i behörighetsregistret, syns i `PERMISSIONS.md` under *Provider connections*, och ett
lyft till produktion som ändrar den behöver en bekräftelse.

**Ett scope kan äga sin anslutning.** Som standard hör en anslutning till tenanten. En app vars
utrymmen ansluter var sitt konto, till exempel en mapp var i en fillagringstjänst, deklarerar
sin landning `bind: 'on-request'`. Då skapar eller uppdaterar, binder och tar scopet bort sin
egen anslutning genom plattformens relä, från workerns anropsväg. Operationen och nyckeln kommer
från den version som scopet kör, aldrig från anropets innehåll.

**En anslutning har det konto som den öppnar som nyckel.** En leverantör vars nycklar inte
namnger sitt eget konto, till exempel en betalningsleverantörs hemliga nyckel, roterade tidigare
den enda anslutningen vid varje inklistring, även med en nyckel till ett annat konto. Nu provar
plattformen kandidaten först och ger anslutningen det konto som provet namnger som nyckel. Samma
konto roteras på plats och behåller sina markörer; ett annat konto blir en andra anslutning; ett
prov som inte kan namnge kontot sparar ingenting. För betalningar är nyckeln kontot *och* dess
läge, så att gå live är en ny anslutning och inte en rotation.

**En app kan leverera sin egen koppling.** En leverantör som heter `<namespace>.<name>`, till
exempel `acme.docbox`, definieras av appen och levereras med `substrat push`. Plattformens egna
leverantörsnamn innehåller aldrig en punkt, så de två kan inte krocka. Plattformen behåller allt
den håller för en plattformskoppling: de förseglade nycklarna, bindningarna, tillståndet, svepet,
tömningen av uppdrag. Det som ändras är var leverantörens kod körs. Ett anrop skickas **in i
appens egen worker**, begränsat av dess deklarerade utgående värdar, och får en kontext för en
anslutning, utan `HostAdmin` och utan tenant-argument. Tillståndet tillämpas bara när anropet
lyckas, så en markör flyttas aldrig förbi arbete som inte landade. Avvägningen sägs rakt ut: den
driftsättningen håller nycklarna i klartext, även en som en tenant skrev in i dashboarden.
`substrat dev` kör en sådan koppling genom den driftade koden i båda ändarna, med en `fetch` som
hålls till de värdar den deklarerade, och kan spela in leverantörens svar under `.data/` och
spela upp dem igen, så att nästa körning inte behöver något nätverk.
`substrat recording scrub` är det enda sättet för en inspelning att lämna `.data/`.

**E-post kan vara en inkommande anslutning.** Ett scope kan få en adress på plattformens
mottagande domän, och varje meddelande till den landar genom en operation som appen
deklarerar, med bilagorna sparade som filer på den entitet som operationen svarar med.
Deklarationen går in i behörighetsregistret som vilken landning som helst. Okända adresser, för
stora meddelanden och avsändare som inte står på tillåtelselistan och inte är bekräftade med
DMARC eller SPF nekas redan i SMTP-samtalet, utan att något sparas. Det gör också e-post utöver
en adress gränser, sextio meddelanden per klocktimme och 250 MiB per UTC-dygn, räknat så att en
vägran inte säger något om vilka adresser som finns och en dubblett aldrig räknas. Efter att
meddelandet tagits emot är det varaktigt: sparat en gång per `Message-ID`, levererat i steg som
fortsätter där de slutade, och obeställbart efter åtta försök. En ägare eller administratör i
ett team hämtar, byter, stänger av och begränsar en apps adress under Integrations i
dashboardens inställningar.

**Vissa utfall landar tillbaka som poster med en och samma form.** En butiksplattforms produkter
och ordrar landar som leverantörsneutrala poster `commerceChange`, och två butiksplattformar
landar dem, så en enda landningsoperation tar emot båda. En betalning genom tenantens eget
betalkonto landar som en `paymentChange`, med en neutral status, din referens, ett belopp med
decimaler och om den var live; webhooken är bara en ledtråd, och plattformen läser tillbaka
utfallet från leverantören innan den landar något. En kalender som läses från sin hemliga adress
landar som `calendarEventChange`. I varje fall förblir ordrarna, betalningarna och det som de
låser upp appens egna.

### Utförare försöker igen, och ordningen är poängen

En utförare körs hos **samordnaren**, inte i DO:n – den agerar genom `HostAdmin`, som ligger
helt utanför scopet. Tömningen är alltså en läsning inne i DO:n, effekten sker utanför, och
journalen skrivs efteråt:

```sql
SELECT o.* FROM _substrat_outbox o
LEFT JOIN _substrat_deliveries d
  ON d.event_id = o.id AND d.consumer_module = ?
WHERE o.type = ?
  AND (d.event_id IS NULL
       OR (d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ?))
ORDER BY o.id
```

"Aktuell" betyder att den aldrig har försökts, eller att den försöks igen och nu har passerat
sin tid för nästa försök. Slutgiltiga rader – levererade, eller obeställbara med
`next_attempt_at IS NULL` – utesluts av joinen.

Journalen skrivs **efter** effekten, med avsikt. Att lägga beslag på en leverans innan den körs
skulle göra leveransen till högst en gång och förlora effekten vid varje krasch däremellan. Att
skriva efteråt betyder att en krasch mitt i effekten leder till ett nytt försök – och därför
måste utförare, liksom konsumenter, tåla att köras flera gånger, med händelsens id som
idempotensnyckel.

Policyn för nya försök gäller **per utförare**, inte som en konstant för hela värden, eftersom
rätt svar skiljer sig:

| | standard |
|---|---|
| `maxAttempts` | 5, inklusive det första; när gränsen nås blir händelsen obeställbar |
| `baseDelayMs` | 1000 ms, fördubblas för varje försök |
| `maxDelayMs` | 300000 ms (5 minuter) – taket för fördubblingen |

med en slumpvariation på ±20 % på varje uträknad fördröjning. De standardvärdena passar en
skrivning i katalogen. En koppling som gör ett utgående HTTP-anrop vill ha en längre svans, och
ställer in en.

Ett misslyckat försök **utan tid för nästa försök** är obeställbart – raden behåller det senaste
felet, och tömningsrapporten räknar det. `ExecutorDrainReport` returnerar `attempted`,
`delivered`, `retrying` och `deadLettered`, och de två sista är de siffror som en hälsoyta
rapporterar. En anropare som ignorerar dem får inte veta något, och det är precis det fel som den
äldre tysta vägen hade.

### Vem som faktiskt försöker igen

Leveransen sker **direkt**: tömningen körs i det anrop som skickade händelsen, så det vanliga
fallet blir klart innan svaret går ut. Utkorgen är *reservskyddet*, inte mekanismen.

Reservskyddet behöver något som kör det, och det är här som referensen delas upp mellan sidor på
ett sätt som verkligen förvirrar. Det är **scope-sveparen** – ett ensamt Durable Object som drivs
av larm i appens egen driftsättning, och som anropar `drainDue` över sin lista av scopes. Inte
plattformssveparen, som är en annan klocka som gör annat arbete på ett annat ställe. Kapitel 11
handlar om båda och om skillnaden.

### Spåret hänger ihop

Att dela upp en ändring i två halvor skulle annars dela upp dess granskningsspår. Därför bär de
administratörsrader som en utförare skriver `causedBy` – id:t för den händelse som orsakade dem.

Det är händelsens id och inte ett separat fält för korrelation, eftersom kuvertet redan bär ett
unikt id som kärnan stämplat, och att återanvända det undviker att bredda ett fruset kontrakt
för att säga något som det redan säger.

## Plattformsuppdrag: att be i stället för att anropa

> **Målarkitekturen.** Knuffen och svepet som det här avsnittet beskriver håller på att ersättas
> som det sätt ett uppdrag levereras på: en mäklare per tenant och app ska äga det från det
> ögonblick det committas.
> [What is decided and what is built](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md#5-delivery-the-broker)
> (på engelska).

Det finns en tredje form, för när en app utan egna befogenheter behöver en privilegierad åtgärd
– att skapa ett syskonscope, till exempel – och inte har några privilegier alls.

`ctx.requestPlatform(request)` skriver en varaktig rad i det här scopets ryggrad
`_substrat_platform_requests`, atomärt med operationen, precis som `emit`. Plattformen hämtar
och utför den senare, och vet vilken tenant det gäller utan att fråga, eftersom den läste det
här scopets DO. Fälten om ursprung stämplas av kärnan; anropet returnerar det nya id:t.

Anropa den **efter** din egen behörighetskontroll. Auktoriseringen är appens beslut,
isoleringen är plattformens. Och den ger mottryck: ett scope som har det högsta tillåtna
antalet väntande uppdrag kastar ett fel i stället för att köa utan gräns.

Sorterna av uppdrag är en sluten mängd: att skapa ett syskonscope eller en hel tenant, arkivera
ett scope, stämma av en hanterad tenants rättigheter, registrera en rad om modellanvändning
(kapitel 14), skicka e-post, köade peer-anrop och familjen `connector:<provider>`. Kapitel 7
följer den publicerade modulen för notiser genom de vägarna, och kapitel 8 ett anrop in i en
annan app. Plattformen använder ytterligare en sort för sina egna svepposter, och modulkod nekas
den, så att en app inte kan förfalska ett utlåtande om sina egna schemaläggningar.

### Hur fort ett uppdrag körs, och knuffen

Ett uppdrag **hämtas**, det skickas aldrig, och som standard är det plattformssvepet som hämtar:
ett cron-jobb var femtonde minut i det driftade kontrollplanet (kapitel 11). Ett uppdrag som
skapas 10.01 kan därför vänta till 10.15. För ett uppdrag som en användare väntar på, som "skapa
min nya filial", är det för långsamt.

Därför finns det en snabb väg, och den har tre delar, var och en ägd av en annan part:

```
operation commits with ≥1 intent
  │  host fires onPlatformRequests(count, scopeId)   ← only after COMMIT, never on rollback
  ▼
vertical sets response header  x-substrat-platform-request: <scopeId>
  │
  ▼
router sees the header → waitUntil(kickDrain)  ← after the response has gone
  │  POST /internal/drain-scope {tenantId, scopeId, namedScopeId}   (service binding + platform secret)
  ▼
control plane drains the routed scope, and the named one, now
```

Headern bär inget innehåll och inga privilegier. Dess värde namnger det scope som uppdragen
skrevs i, eftersom en worker som serverar flera scopes under ett värdnamn väljer scope per
anrop, så det routade scopet är inte alltid där uppdragen finns. Kontrollplanet tömmer alltid
det routade scopet, och tömmer också det namngivna scopet när båda är aktiva installationer
(aktiva, inte en förhandsversion eller en förgrening) av samma tenant och app. Det härleder båda
på nytt från katalogen och hämtar helt enkelt, så en förfalskad eller felaktig header kostar en
tom hämtning. Användaren väntar aldrig heller på knuffen, eftersom routern kör den efter att ha
returnerat svaret. Med den blir ett uppdrag klart på några sekunder.

**Delen som folk missar är appens.** Kärnan exponerar signalen och sätter inte headern åt dig.
En app väljer att vara med när den skapar sin stub:

```ts
const stub = await host.getScope(principal, tenantId, scopeId, {
  onPlatformRequests: (_count, scope) => c.header(PLATFORM_REQUEST_HEADER, scope),
});
```

En app som hoppar över detta fungerar ändå, och dess uppdrag väntar på svepet. Det är den
avsedda riktningen för fel: knuffen är bara ett råd, och **en missad knuff kostar ett
svepintervall, aldrig ett uppdrag**. Det är också därför som "att skapa fungerar men tar en
kvart" nästan alltid är en app som aldrig kopplade in headern, och inte en långsam plattform.

En tömning som kastar ett fel lämnar uppdraget som `pending` till nästa hämtning. Efter 100
försök (ungefär ett dygn i svepets takt) avslutas det som `failed` och registrerar ett
driftfel, så att ett uppdrag som fastnat till slut blir synligt.

### Att läsa utfallet

Utfallet kommer tillbaka. `ctx.platformRequests(filter)` läser det här scopets egen journal över
uppdrag – nyast först, filtrerbar efter sort och status – med det `result` eller `lastError` som
plattformen satte. Den läsningen finns av ett konkret skäl: ett avtal vars begäran om underskrift
slutade som `failed` kan säga det på sin egen skärm, i stället för att visa ett dokument som ser
ut att vara ute för underskrift men inte är det. Kärnan äger varje skrivning till den tabellen,
så en status är alltid plattformens svar.

### Hur plattformen får veta

Ingenting lämnar scopet inne i transaktionen. Uppdraget är en rad; något utanför måste lägga
märke till den. Två saker gör det, och de är inte alternativ.

<ScopeDrain />

**Knuffen** är den snabba vägen. Appen flaggar sitt svar, och routern – det enda hopp som redan
vet vilken tenant och vilket scope den just serverade – returnerar svaret och ber sedan
kontrollplanet att tömma det scopet. **Svepet** är garantin: var femtonde minut går plattformen
igenom varje aktivt scope och tömmer det som väntar, så en knuff som gick förlorad kostar en
väntan och aldrig ett uppdrag.

Knuffen är säker av ett skäl som är värt att säga. Den bär ingen data. Den namnger ett scope, och
kontrollplanet läser det scopet självt och härleder tenanten på nytt från sin egen katalog, så
det mesta en knuff kan göra är att få ett scopes eget arbete att ske tidigare.

Ett tredje sätt är byggt och avstängt som standard: **scopet väcker sig självt.** Efter varje
commit gör scopet två läsningar som bara rör index, det senaste uppdraget och om en händelse
fortfarande inte har skickats vidare, och ställer in sitt eget larm: två sekunder för ett
uppdrag, fem minuter för händelser som inte skickats, så att ett upptaget scopes leveranser till
sjön samlas ihop. Med det påslaget körs ett uppdrag två till fyra sekunder efter commit från
varje dörr, inte bara från den som routern råkade servera, och svepet blir en kontroll som
lämnar arbete yngre än en timme åt sitt scope och fortfarande räddar allt som är äldre. Ett
scope utan aktivitet ställer inte in något och kostar ingenting.

### Leveransmäklaren, byggd och avstängd

Allt ovan hålls ihop av två mekanismer som aldrig var tänkta att vara ett leveranssystem: ett tak
för hur många uppdrag som får vänta, som nekar din operation när plattformen ligger efter, och
en knuff plus en genomgång, som låter ett meddelande vänta på ett svep som också besöker alla
andra. Det som ersätter dem är byggt, och **det är avstängt om inte plattformens personal slår
på det för en tenant**, vilket de gör en tenant eller en app i taget. Läs det här som hur
leveransen kommer att fungera, inte hur den fungerar för dig i dag.

En **leveransmäklare** är ett objekt per tenant, app och miljö. Direkt efter att ett scope
committat lämnar det till mäklaren det som det skickade och de uppdrag det skapade; mäklaren
sparar varje meddelande en gång, efter id, och bekräftar i samma transaktion, så en upprepad
överlämning sparar ingenting två gånger. Inom plattformen sker leveransen i praktiken en gång;
utåt sker den minst en gång, med en `Idempotency-Key` som kärnan sätter. Därifrån gäller
policyn per mottagare:

- **Nya försök** är som standard åtta, med en väntan på en sekund som blir fyra gånger längre
  varje gång, upp till tio minuter. Ett serverfel, en `408` eller en tidsgräns leder till ett nytt
  försök; varje annan vägran gör meddelandet obeställbart direkt, eftersom inget antal försök
  lagar ett innehåll som mottagaren aldrig kommer att ta emot.
- **En `429`, eller vilken `Retry-After` som helst, betyder sakta ner, inte ett misslyckande.**
  Inget försök förbrukas, och mottagaren får ingenting förrän väntan har passerat.
- **En mottagare som fallerar pausas.** Efter fem misslyckanden i rad med nya försök får den
  ingenting på trettio sekunder, sedan exakt ett prov; ett misslyckat prov fördubblar pausen, upp
  till tio minuter. Ett pausat meddelande förbrukar inga försök medan det väntar.
- **Ordningen hålls bara där den efterfrågas, och bara per nyckel.** En nyckel som fastnat
  stoppar den nyckeln hos den mottagaren, och inget annat. När det första meddelandet i en ordnad
  fil blir obeställbart väntar meddelandena bakom det, eftersom att leverera förbi det skulle
  bryta den ordning som mottagaren bad om.
- **Ett obeställbart meddelande sparas i fjorton dagar**, och appens vyer under Data visar kön per
  mottagare, med varför varje väntande meddelande väntar, och de obeställbara med knappar för att
  skicka igen och kasta. Innehållet visas för tenantens ägare och administratörer och aldrig för
  plattformens personal.

Avsändarens halva deklareras i manifestet bredvid de händelser som en app skickar: en
ordningsnyckel (entiteten som skickade händelsen, eller ett fält i nyttolasten), en livstid som
räknas från commit, och om en upprepning är säker. En nyckel som är händelsens subjekt-id nekas,
eftersom nyckeln sparas där ingen radering skriver om den. Mottagarens halva deklareras på varje
post i `events.consumes`: försök, fördröjning, slumpvariation och ordning. Båda är valfria, och
det som utelämnas får plattformens standard.

Varje apps **`asyncapi.json`**, incheckad och kontrollerad av en grind som dess andra genererade
filer, anger varje händelse som appen skickar och tar emot, med nyttolastens schema och den
leveranspolicy som var och en färdas under, och appens sida `/api/docs` erbjuder den bredvid
HTTP-API:t. Den delen har ingen brytare: det är vad en apps bygge ger i dag.

Mäklaren körs per tenant, eller per app i en tenant, i ett av tre lägen: **off**, standardläget;
**shadow**, som registrerar varje meddelande och inte anropar något, bredvid tömningen som
fortfarande gör jobbet; och **live**, där mäklaren ber om att varje uppdrag ska köras. Scopes för
förhandsversioner och förgreningar är alltid avstängda. Medan en tenant är avstängd kostar det en
sparad läsning per commit; i shadow ungefär fjorton skrivna rader per meddelande. De två taken
för väntande uppdrag slutar neka först när varje tenant är live, så till dess misslyckas
fortfarande en operation som skapar sitt trettiotredje väntande uppdrag.

## Varför en publicerad modul som sätts samman genom händelser inte har några exporter

Den publicerade modulen för fakturering tar emot `workorder.completed` *och*
`commerce.order-placed`, händelser från två olika domäner, utan att importera en enda typ från
någon av producenterna. Av dem bygger den en kunds **faktureringsunderlag**, raderna som en
faktura ska ställas ut från (kapitel 14). Den har med avsikt **inga exporter i scopet**: appen
skickar, den publicerade modulen tar emot, och appen läser tillbaka resultaten genom den
publicerade modulens egna operationer eller genom att ta emot dess händelser.

Det är inget förbiseende. Att den publicerade modulen är den enda som skriver sina rader är det
som skyddar invarianter som oföränderligt-efter-export från en anropare som bara gjorde halva
jobbet. Kapitel 7 handlar om när man ska välja den formen och när ett direkt anrop.

## Schemaversioner, och varför dubbla händelser inte är ett alternativ

Fält i en händelses nyttolast är **frusna när de väl levererats**. Att byta namn, ta bort eller
byta typ betyder en höjning av `schemaVersion`, och en höjning är en **ersättning** – du kan inte
skicka v1 och v2 sida vid sida under en avvecklingsperiod.

Skälet är mekaniskt, inte filosofiskt. Konsumenter väljs enbart på händelsens *typ*
(`WHERE o.type = ?`), och den `schemaVersion` som en post i manifestets `consumes` bär kastas bort
vid registreringen. Att skicka båda versionerna levererar alltså **båda** till samma konsument.
Den publicerade modulen för fakturering har en exporthändelse som är tänkt att tas emot av en
koppling för bokföring. Ingen tar emot den än (kapitel 14), men när någon gör det blir dubbla
händelser en dubbel faktura i produktion, i tysthet. Regeln är inte heller hypotetisk:
exporthändelsen har genomgått exakt en versionshöjning, och den levererades som en ersättning.

En ersättning misslyckas i stället högljutt: en v1-konsuments strikta tolkning avvisar v2, och
händelsen blir obeställbar där någon ser den. Högljutt och stoppat slår tyst och dubblerat.

Begränsningen gäller **leverans inom scopet**. Importer mellan appar matchar redan på
`(type, schemaVersion)` och håller inne en händelse som inte stämmer, som obeställbar. Den nyare
transporten ändrar inte hur lokala konsumenter väljer sina händelser. Kapitel 8 följer den
exporterade händelsen över till den andra databasen och förklarar dess separata
versionskontrakt.

## Händelseströmmen är granskningsloggen

Eftersom varje händelse bär tenant, scope, aktör, entitet och tid – stämplat, inte angivet – *är*
strömmen granskningsloggen. Komplett genom konstruktionen. "Vem gjorde vad, när, med vilken
entitet" är en fråga, och svaret är samma data som rapporteringen körs på.

Därför är det en tillåten projektion att läsa en entitets historik ur `_substrat_outbox` – regel
3 förbjuder *skrivningar* i ryggraden, inte läsningar – och därför finns `readTimeline` och
`readHistory` i stället för att alla skriver sin egen `SELECT`.

Samma händelser lämnar också scopet för en mer långlivad lagring. Svepet som ritades ovan skickar
varje scopes händelser som inte skickats till plattformens händelsesjö på nivå 2, där historik
över flera scopes och över lång tid kan frågas, och markerar var och en som skickad först när
sjön har bekräftat den. Ett fel däremellan skickar samma händelser igen, vilket händelsens `id`
gör ofarligt; att markera först skulle riskera en lucka som ingenting kunde upptäcka. Att skicka
tar i sig inte bort något från scopet: utkorgen betjänar fortfarande konsumenter, entiteters
historik och varje entitets version. En skickad händelse rensas från scopet 90 dagar senare, så
"komplett genom konstruktionen" beskriver strömmen som helhet, scope och sjö tillsammans. En
händelse som bär personuppgifter skickas med sin nyttolast **förseglad** med en nyckel för den
person den handlar om, så att en radering som förstör den nyckeln når också sjöns kopia. Kapitel
13 säger vilka läsningar som ser vilken del av den.

---

**Nästa:** [Behörigheter och identitet →](/sv/bok/06-permissions-and-identity)
