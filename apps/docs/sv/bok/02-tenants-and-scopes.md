# 2. Tenanter, scopes och en databas var

Allt i Substrat hänger på ett enda strukturellt beslut, och det är det du ska förstå
först, eftersom varje senare mekanism formas av det.

## Två nivåer, formade som ett träd

En **tenant** är företaget som betalar dig. Ett **scope** är ett isoleringsområde inom det
företaget.

<TenancyTree />

Vad ett scope *betyder* bestäms av dina ord, inte av kärnans: en bostadsrättsförening för en
fastighetsförvaltare, en filial för en kedja, ett kundföretag för en byrå, ett varumärke för
ett förlag. Användare hör till tenanten, till ett scope, eller till flera scopes med olika
roller i vart och ett.

Den här formen finns i nästan varje branschinriktad B2B-produkt, och den är nästan omöjlig
att bygga in i efterhand – därför ägs den av kärnan i stället för att vara en konvention du
följer. Två detaljer är bra att känna till tidigt:

- **Scope-id är globalt unika ULID**, inte räknare per tenant. En händelse eller en opak
  referens behöver aldrig tenanten för att bli entydig. Men varje API i kärnan tar ändå paret
  `(tenantId, scopeId)` och kontrollerar det mot varandra – så att ett fel i anropande kod
  där fel part får fel befogenhet **misslyckas stängt** i stället för att leda till någon
  annans scope.
- **Ett scope har en typ, som bestäms när det skapas.** I de flesta appar är alla scopes
  likadana, och en app som inte deklarerar något får en implicit typ, `home`, som rymmer
  varje modul, roll och lager. En app vars scopes är olika saker deklarerar sina typer i den
  behörighetsyta som den redan skriver:

```ts
definePermissions({
  modules: [clinic, record],
  roles: [staff, administrator, patient, clinician],
  scopeTypes: [
    { name: 'home', modules: ['clinic'], roles: ['staff', 'administrator'], children: ['record'] },
    { name: 'record', modules: ['record'], roles: ['patient', 'clinician'], stores: ['GRAPH'], accepts: ['parent', 'direct'] },
  ],
});
```

Varje typ namnger sina egna moduler, roller och lager, vilka typer den får ha som barn, och
vilka vägar in den tar emot. Ett scope kör bara sin egen typs migreringar, så det bär inga
andra typers tabeller, och en operation utanför dess typ nekas. Behörighetsdiffen och
migreringsdiffen som ett lyft till produktion visar bedöms per typ.

**Ett scope kan ha en förälder.** Ett barn skapas av plattformsuppdraget `provision-child`,
som är det enda som skriver länken, och länken går inte att ändra när den väl är skriven.
Den är en nivå djup: ett barn till ett barn nekas, och det gör också en förälder i en annan
tenant, en typ som föräldern inte listar som barn, och en förälder som inte är aktiv. När en
förälder arkiveras arkiveras dess barn, och en förälder kan inte rensas bort så länge ett
barn inte är det. Värdkod når ett barn bara genom dess förälder, som en person vars egna
tilldelningar i barnet kontrolleras. Ett barn kan ännu inte anropas *som appen*: varje
deklarerad väg in är en persons, och det lämnas öppet i stället för att tyst tillåtas.

**Varje app har ett hemscope i varje tenant**, som håller det som gäller hela tenanten inom
den appen. Ingenting sparas för att säga vilket det är: det är appens tidigaste aktiva
installation i tenanten, så en app som installerades innan typer fanns har redan ett, utan
någon migrering. Ett scope med typ som inte anger någon förälder blir barn till hemscopet.

De fullständiga entitetsdefinitionerna finns i [Tenants & scopes](/concepts/tenancy) (på
engelska).

## Ett scope, en databas

Här är den del som spelar roll. Ett scope är inte en partitionsnyckel. Det är **en egen
databas**.

I den lokala adaptern är det en SQLite-fil. I den driftade körmiljön är det ett Durable
Object som lagrar i SQLite. Det finns inget delat kluster och ingen delad tabell med en
kolumn `tenant_id`. En fråga som ställs inne i ett scope ställs mot lagring som innehåller
det scopets rader och inget annat.

<ScopeTopology />

Följ konsekvenserna:

**Läsningar över tenanter förhindras inte, de är omöjliga.** Det finns inget `WHERE
tenant_id = ?` att glömma, eftersom den andra tenantens rader inte finns i databasen du
frågar. Branschens vanligaste fel med flera tenanter har ingen syntax här.

**Skadan stannar i ett scope.** En trasig rad, en fråga som skenar, en migrering som kastar
ett fel – allt stannar i en kunds enda domän. Det finns ingen låskonkurrens mellan tenanter,
eftersom det inte finns något delat lås.

**"Ge mig en kopia av produktionen" är en kopia av en sak.** Ögonblicksbilder, förgreningar
och förhandsmiljöer (kapitel 10) är billiga eftersom ett scopes hela tillstånd är en
fristående sak. I ett delat kluster är det ett projekt med export, filtrering och import;
här är det en kopia. Ett stort scope kopieras en sida i taget, och ett som fortsätter att ta
emot skrivningar medan det kopieras hämtas ikapp i stället för att man väntar på det, men
det är fortfarande ett scopes rader och ingen annans.

**Att radera en kund är att radera databaser.** Att rensa bort ett scope förstör en fil;
att rensa bort en tenant går igenom varje scope under den och tömmer sedan tenantens egna
rader med personuppgifter och inställningar. Det är en verklig egenskap när någon begär att
bli raderad, och en verklig risk också – kapitel 15 tar upp vad som faktiskt frigör de
byten, eftersom svaret är mindre automatiskt än du kanske tror, och eftersom gravstenarna och
administratörsloggen är byggda för att överleva det.

Kostnaden är lika verklig: **du kan inte göra join över scopes**. En fråga som "hur många
arbetsordrar slutförde den här tenanten det här kvartalet, i alla fyrtio filialerna" är
fyrtio läsningar och en sammanslagning, inte en `GROUP BY`. [Reads & scaling](/concepts/reads)
(på engelska) är sidan om hur det hanteras – projektioner, D1 per tenant, och vad som ärligt
talat fortfarande är öppet.

## En andra sorts lagring, ansluten och inte inbyggd

Ett scope, en databas är regeln. Bredvid den finns nu ett avsiktligt tillägg, och det är värt
att möta det här så att det inte ser ut som ett undantag senare.

Ett **lager** är ett objekt som plattformen driver åt ett scope, för en sorts data som
scopets SQLite har fel form för. Det första är en graf. En app deklarerar det i sitt
paketmanifest och konstruerar det aldrig själv:

```ts
// substrat.runtimeNeeds
scopeStores: [{ binding: 'GRAPH', driver: 'graph' }]
```

Värdkod når det med `getScopeStore`, som med avsikt inte är ett fält på scopets stub: ett
lager är inte en del av ett scopes data. Det är en separat sak som scopet är anslutet till,
med en livscykel som plattformen sköter.

**Ett anrop till ett lager kräver ett bevis som en operation har präglat.** Appen deklarerar
vilken behörighetsnyckel varje operation på lagret anropas under, bredvid sina scopetyper:

```ts
definePermissions({ stores: [{ binding: 'GRAPH', operations: { query: 'graph.read' } }] });
```

En operation anropar `ctx.storeProof('GRAPH', 'query')`, som kontrollerar nyckeln för
anroparen och sparar ett bevis i scopets ryggrad, i operationens egen transaktion, giltigt
för ett anrop av den anroparen i en minut. Lagrets dörr förbrukar beviset i scopets egen kö
innan den anropar lagret, och nekar ett anrop som inte bär något. Ett lager nås alltså på
samma sätt som en rad: genom en operation som kontrollerade en behörighet först. Nycklarna
står i appens `PERMISSIONS.md`, så de ingår i den behörighetsdiff som en människa läser.

Det intressanta är vad appen *inte* väljer, eftersom varje sådant val vore ett sätt att vända
ett delat objekt mot en annan tenant:

- **Objektets namn.** Värden bygger det av fakta som den själv intygar: tenanten, appen,
  scopet, bindningen. En anropare som kunde namnge sitt eget objekt skulle kunna skriva i
  någon annans.
- **Skriptet.** Det finns ett lagerskript per drivrutin och app, så en drivrutins kod kan
  inte se mellan appar alls.
- **Om ett anrop är äkta.** Varje anrop bär ett signerat kuvert, som kontrolleras innan
  drivrutinens egen kod körs, och släpps in en gång. Att ha bindningen utan nyckeln ger dig
  ingenting.
- **Vem anropet görs för.** Drivrutinen får veta anropets aktör, och en app kan inte namnge
  någon. I dag är det alltid appen. Ett anrop för den inloggade personen, där routern
  kontrollerar personens token mot den inloggning som plattformen registrerat för appen och
  i stället ger drivrutinen ett stabilt pseudonymt id, är byggt bakom en
  plattformsinställning som är avstängd.
- **Vilken kod som körs.** En drivrutin registreras i plattformens kodförråd, och en utgåva
  av den körs först när en person i plattformens personal har godkänt den utgåvans byte.

Ett lager måste också vara med i allt som ett scope gör: radering når det, en dump av ett
scope tar med det, en kopia behåller det, lagringsmätaren mäter det, och när ett scope
raderas **spärras** dess lager först, så att ett raderat lager svarar `410` på varje senare
anrop, hur det än var signerat. En drivrutin kan inte registreras förrän den svarar på varje
sådan reserverad operation, och det är så livscykeln garanteras i stället för att man hoppas
på den.

Läget är den ärliga delen. Drivrutinen `graph` är registrerad, och om en utgåva av den är
godkänd, och därmed om ett lager körs, är ett faktum om varje miljö: den driftade plattformen
hade inte satt upp sitt flöde för utgåvor när detta skrevs, så ingen driftad apps lager
innehåller ännu en enda byte. **Inget lager delas mellan appar.** En tidigare design för ett
lager för hela tenanten, som flera appar ansluter till, övergavs: ett lager som flera appar
skriver i är en databas som delas av appar som versioneras var för sig, och det är just den
kopplingen som scopes finns för att förhindra. [Scope stores](/concepts/scope-stores) (på
engelska) har kontraktet.

## Strikt serialisering

Inne i ett scope **körs en operation i taget, till slutet**, innan nästa börjar.

Det är en starkare garanti än de flesta databaser ger, och den tar bort en hel kategori av
kod. Ingen sammanflätad läs-ändra-skriv. Ingen förlorad uppdatering. Ingen radlåsning i
modulkod, inget `SELECT … FOR UPDATE`, ingen loop med optimistiska nya försök. En hanterare
som läser ett saldo, fattar ett beslut och skriver tillbaka det är korrekt som den står,
eftersom inget kördes däremellan.

Det upprätthålls uttryckligen, i båda adaptrarna, av en uppgiftskö per scope – ungefär
femton rader kod:

```ts
export class OperationQueue {
  private tail: Promise<unknown> = Promise.resolve();

  enqueue<T>(op: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(op);
    // The chain must survive failures; callers still see the rejection.
    this.tail = result.catch(() => undefined);
    return result;
  }
}
```

På Cloudflare står den här kön *framför* Durable Objectets egen ingångsgrind i stället för
att förlita sig på den. Grinden finns på riktigt, men den släpper igenom mer än den borde:
den tillåter subtilare sammanflätningar kring await som inte rör lagringen. Kärnan och
modulkoden får förlita sig på strikt serialisering och inget svagare, så adaptern
upprätthåller strikt serialisering själv i stället för att ärva vad plattformen råkar
erbjuda. De två adaptrarna menar då samma sak med "serialiserad", och det är det som gör att
en och samma konformitetssvit kan hålla båda.

Serialiseringen gäller **per scope**. Två operationer på samma scope köar. Två operationer
på olika scopes, i samma tenant eller inte, körs i samma ögonblick mot olika databaser, och
ingen av dem kan sakta ner den andra. Kapitel 4 tar upp vad en långsam operation håller
fast, och hur en app håller verkligt långsamt arbete utanför kön.

Det du ska lägga märke till är mönstret, eftersom det återkommer: där plattformens garanti
ligger *nära* kontraktet implementerar Substrat kontraktet ändå, i stället för att
dokumentera glappet.

## Klongränsen

Indata och resultat korsar scopegränsen som **strukturerade kloner** – även när anroparen
och scopet ligger i samma process.

Modulkod kan alltså aldrig hålla en referens till något utanför sitt scope, och kod utanför
kan aldrig hålla en referens in i det. Det finns inget objekt som delas över gränsen och som
kan ändras av misstag. Lokalt är det avsiktligt extra arbete; på Cloudflare är det gratis,
eftersom gränsen är ett verkligt RPC-hopp. Att göra det lokalt också är det som hindrar
"fungerar på min maskin, fallerar i produktion" från att bli en kategori av fel – den lokala
körmiljön är den strikta.

## Underförstådd tenant

När du väl håller en stub för ett scope skickar du aldrig ett tenant- eller scope-id igen.

```ts
const stub = await host.getScope(principal, tenantId, scopeId);
await stub.invoke('workorder/create', { title: 'Leaking radiator' });
```

Hanteraren bakom `workorder/create` får en kontext som redan är bunden till den tenanten och
det scopet. Den har ingen parameter för dem, så det finns ingen parameter att få fel, och
inget anropsställe där rätt id kan skickas till fel operation.

Att hålla stubben *är* behörigheten att prata med det scopet – den är en befogenhet i sig,
och att skapa en är kontrollerat (kapitel 3). Scopet kontrollerar ändå varje anrop mot sina
egna åtkomstregler, eftersom en befogenhet som aldrig kontrolleras igen är en befogenhet som
inte går att återkalla.

## Var ett scope bor bestäms en gång

Två fält bestäms när scopet skapas och ändras aldrig efteråt:

**`jurisdiction`** – `eu`, `us` eller `global`. Var datan lagras är en egenskap hos scopet
från födseln. `global` är det ärliga namnet på obegränsat, vilket varje scope är i dag; `eu`
och `us` namnger garantier vars upprätthållande (Durable Object-jurisdiktioner,
Regional Services) inte är byggt ännu, så att skapa scopes med dem är spärrat för
närvarande. Orden levereras före upprätthållandet med avsikt, just *eftersom* fältet inte kan
ändras: ett scope som fick ett värde som ingen kunde namnge senare skulle kräva en
datamigrering i stället för en inställningsändring.

**`storageShape`** – `A` (DO:ns inbyggda SQLite är primär) för allt i dag; `B` (ett DO i
kontrollplanet framför D1 per tenant) är designat men inte byggt.

Ett Durable Object kan inte flytta. Det är inte en begränsning i Substrat utan i
plattformen, och det är därför detta är beslut som fattas när scopet skapas och inte
inställningar.

## Tillstånden som ett scope går igenom

```
provisioning → active ⇄ suspended
                  ↓
              archiving → archived → reaped
```

`active` tar emot trafik. `suspended` misslyckas stängt – varje `getScope` nekas – men
datan är orörd och övergången går att ångra. `archived` är vilande och går att ångra; byten
finns kvar. **`reaped` är slutgiltigt**: lagringen har tömts, raden i katalogen finns kvar
som en gravsten för granskningshistoriken och för att spärra namnet, och det finns ingen
återställning.

Tenanter har en motsvarande stege – `active`, `suspended`, `deleting`, `reaped` – där
`deleting` är ett ångringsbart respitläge som gör varje scope under tenanten vilande utan
att frigöra något.

Det som är värt att påpeka här, och som kapitel 15 återkommer till: **ingenting flyttar ett
scope från `archived` till `reaped` av sig självt om du inte har ställt in det**. Cloudflare
skräpsamlar aldrig ett Durable Object. Ett arkiverat scopes byte finns kvar på obestämd tid
tills något uttryckligen tömmer dem, och svepet som kan göra det måste slås på, eftersom
operationen inte går att ångra. Att radera en app från dashboarden är den uttryckliga vägen:
den tömmer scopet och varje kopia av det, där den förr bara arkiverade scopet och lovade en
radering som ingenting utförde.

---

**Nästa:** [Vägen för ett anrop →](/sv/bok/03-one-request)
