---
description: "Autentisering är en skarv, auktorisering ägs av kärnan. Behörighetsnycklar, roller på noder, tilldelningar per entitet, den fasta algebran med fyra regler, och varför en kontroll aldrig lämnar scopet."
---

# 6. Behörigheter och identitet

Två frågor som ser ut som en men inte är det.

**Autentisering** frågar vem någon är. Den sker vid kanten, den involverar en utfärdare, och
Substrat har ingen åsikt om något av det utöver hur skarven ser ut.

**Auktorisering** frågar vad de får göra. Den ägs av kärnan, den är indata till
upprätthållandet, och den delegeras aldrig till en autentiseringsleverantör – eftersom en
auktoriseringsmodell som bor hos din identitetsleverantör är en modell som du inte kan resonera
om, versionera, jämföra eller ta med dig.

## Autentisera: den neutrala skarven

En app är en förlitande part i OIDC. Inloggning är en omdirigering till en utfärdare och
tillbaka; appen har inget lager av inloggningsuppgifter, håller inga lösenord och implementerar
inget flöde för att återställa dem.

Det som kommer tillbaka är ett `sub` – en identifierare för subjektet från utfärdaren. Det är
ännu ingenting. Tenantens identitetskatalog kopplar `sub` → `PrincipalId`, och ett `sub` utan
koppling är en person som har autentiserat sig perfekt och får göra **ingenting**. De två
halvorna är verkligen oberoende: att bevisa vem du är ger dig ingen befogenhet alls.

Kopplingen görs vid appens dörr (kapitel 3), på ett av några få sätt: ägaren tar ägarplatsen,
en inbjuden person släpps in med den adress som utfärdaren har verifierat, eller ett plugin
frågar den app som äger dess personer (kapitel 8). Först när dörren har en principal körs appens
egen join, när personen kommer första gången; en join ger en principal dess post och former, den
kopplar inte en inloggning. Inget av detta sker inne i en operation, och inget av det avgörs av
en adress som anroparen skrev in.

Varje demoapp i kodförrådet använder bara OIDC, och den lokala utvecklingen bygger på en
riktig OIDC-leverantör (`@substrat-run/dev-issuer`) vars enda genväg är att `/authorize` listar
namn i stället för att fråga efter ett lösenord. Den lokala inloggningen *är* alltså samma
rundtur som i produktion, och att byta utfärdare är att ändra `OIDC_ISSUER`, inte att ändra kod.
Det finns ingen särskild autentisering för utveckling som kan glida isär.

[Authentication & identity](/concepts/identity) (på engelska) har detaljerna – utfärdare,
adaptrar, synkronisering vid första inloggningen och flödet där ägaren gör anspråk på en
nyskapad instans.

## Auktorisera: tre saker som skrivs

Människor, och AI-agenter under granskning, skriver exakt tre sorters saker.

**Behörighetsnycklar** – strängar med modulens namnrymd, deklarerade i manifestet med
beskrivningar som en människa kan läsa:

```
workorder:create   Create work orders
workorder:report   Start work, report time and material
invoicing:export   Export an invoice basis (makes it immutable)
```

**Roller på noder** – en roll samlar behörigheter; en tilldelning binder en principal till en
roll **på en nod i tenantträdet** (tenantens rot, eller ett scope), och ärvs nedåt.

```ts
host.admin.assignRole({
  principalId: tech,
  roleKey: 'technician',
  node: { tenantId, scopeId: stockholmBranch },  // scopeId: null = whole tenant
});
```

**Befogenhetstilldelningar** – en behörighet, en nod, valfritt avgränsad till **en entitet** och
dess deklarerade ättlingar, och valfritt tidsbegränsad:

```ts
host.admin.grant({
  principalId: portalCustomer,
  permission: 'workorder:read',
  node: { tenantId, scopeId: branch },
  entity: { entityType: 'facility', entityId: theirBuilding },
  expiresAt: nextMonth,
  grantedBy: adminPrincipal,
});
```

En app som deklarerar scopetyper (kapitel 2) anger också vilka roller varje typ har. En roll som
en typ inte har nekas vid varje dörr som placerar en roll i ett scope av den typen, så en
patientroll kan inte delas ut i en kliniks hemscope. En typ kan namnge den roll som dess ägare
placeras i, och när scopet skapas och när ägarskapet lämnas över placeras ägaren i den rollen på
ett scope av den typen.

Tilldelningar som avgränsas till en entitet är hur en kund, en styrelseledamot eller en
underleverantör bara ser *sina* saker i ett delat scope. En tilldelning kan också gälla en
organisation, och medlemmarna når den genom sitt medlemskap.

Det är hela den *administrativa* ytan, och det finns ingen fjärde sorts sak att skriva. Det som
kommer senare i kapitlet är inte en fjärde sort utan en fjärde *författare*: en användare som
delar en post inifrån en operation, vilket skapar en befogenhetstilldelning med exakt formen
ovan.

## Hur en kontroll besvaras

<PermissionPipeline />

Internt kompilerar kontrollen de tre sakerna till relationstupler
(`subject → relation → object`) och utvärderar med en **fast algebra med fyra regler**:

1. **Rollexpansion** – principalen har en roll, rollen bär en behörighet.
2. **Arv i tenantträdet** – en behörighet på en nod flödar ner till underliggande scopes.
3. **Föräldrakanter mellan entiteter** – deklarerade i manifest (`workorder → facility`) och
   skrivna vid körning av `ctx.link`; tilldelningar som avgränsats till en entitet flödar längs
   dem, med ett tak för djupet.
4. **Organisationsmedlemskap** – tilldelningar till en organisation når dess medlemmar.

Ingen negation. Inga konfigurerbara omskrivningsregler. Appar ser eller skriver aldrig tupler.

En sak ligger utanför algebran och ovanför den. Ett anrop som en annan app gör **som en person**
bär en delegering, och de delegerade nycklarna är ett tak som tillämpas på varje beslut:
kontrollen svarar som vanligt och nekar sedan allt som delegeringen inte listar. Den kan inte
vidga det som personen har. Kapitel 8 följer var det anropet kommer ifrån.

Den fasta algebran är poängen. Ett policyspråk som är rikt nog att uttrycka vad som helst är
rikt nog att uttrycka en policy vars beteende ingen kan förutsäga, och frågan "varför kan den
här personen se det här?" slutar ha ett svar. Fyra regler har alltid ett svar.

## Kontrollen lämnar inte scopet

Det här är designbeslutet med de mest vidsträckta följderna, så det är värt att säga rakt ut.

Tupler för scopes och entiteter (regel 2 och 3) bor i scopets egen databas och utvärderas inne i
dess serialiseringsdomän. Fakta på tenantnivå – rolldefinitioner, rolltilldelningar,
tilldelningar för hela tenanten, organisationsmedlemskap (regel 1 och 4) – gäller hela tenanten,
så kontrollplanets katalog är deras auktoritet.

Vilken katalog det är håller på att ändras. Det enda objekt som håller varje tenants rader delas
upp i ett litet globalt register och **ett katalogobjekt per tenant**. Roller, medlemskap,
tilldelningar, rättigheter, identitetslänkar och anslutningar speglas redan in i varje tenants
eget objekt, fylls på i efterhand och jämförs, och en tenant kan ställas om så att den läser och
skriver dem där först. Vart och ett av de stegen ligger bakom en brytare som är avstängd som
standard, och en omställning nekas för en tenant vars jämförelse aldrig läste de tabeller som
den skulle frysa. Tills en tenant har ställts om är den delade katalogen auktoriteten, och
ingenting i hur en kontroll besvaras ändras åt något håll.

Men **kontrollen läser aldrig katalogen under ett anrop.** Kontrollplanet *projicerar* de
fakta till tabeller i scopet (`_substrat_roles`, `_substrat_tenant_tuples`) när de **skrivs**,
och kontrollen läser projektionen exakt som den läser scopets tupler.

> Kontrollplanet är en **auktoritet vid skrivning som projicerar in i scopes**. Det är aldrig
> ett beroende vid läsning på anropets väg.

Kostnaden flyttas från läsvägen (varje anrop) till skrivvägen (sällsynta ändringar av roller och
tilldelningar), och det är rätt riktning för ett system med många tenanter och mest läsningar.
Och det är det som gör ett scope verkligt isolerat: en app kan köras som en egen Worker **helt
utan bindning till kontrollplanet**, och det är den formen som en app som kunder skickar upp
levereras i.

Följden för konsistensen är liten och går bara åt ett håll. Tilldelningar och roller på scopenivå
förblir synkrona och direkt konsistenta – kontrollen körs i scopets egen serialiseringsdomän, så
frågan "landade min skrivning" finns inte. Bara ändringar *på tenantnivå* blir konsistenta i
efterhand över en tenants scopes, begränsat av utspridningen vid skrivning och ett
avstämningssvep.

Och riktningen för fel är säker: **en projektion som saknas eller är tom är ett nej**, byte för
byte samma väg som ett vanligt nej. Data som saknas kan bara ta bort befogenheter, aldrig ge dem.

## Nycklar som bara plattformen får ha

Vissa nycklar är inte en persons att ha. En publicerad moduls eget schemalagda arbete körs som en
systemprincipal, och assistentmodulens `assistant:run` är det som låter en körning skriva
assistentens del av en konversation. Om en person kunde ha den skulle de kunna lägga till
händelser i sin egen tråd som posten sedan tillskriver assistenten.

Det var tidigare en rad i en tabell i ett lintverktyg. Nu är det ett faktum som nyckeln
deklarerar om sig själv, `holder: 'system'` på dess post i manifestet, och att en modul markerar
en nyckel räcker, så en app kan inte häva en publicerad moduls reservation genom att deklarera
samma nyckel igen. Eftersom det är en deklaration kan den upprätthållas överallt där en nyckel
skulle kunna delas ut:

- **`substrat push`** nekar en roll, en form av entitetstilldelning eller en ägartilldelning som
  bär en reserverad nyckel, innan något laddas upp, och kontrollplanet nekar den igen utifrån det
  register det tog emot i stället för att lita på klienten som byggde det.
- **Scope-värden** nekar vid körning, utifrån de moduler som den faktiskt registrerar: varje dörr
  som en persons roll går genom, varje rå tilldelning, `ctx.grant` vem som än anropar den, en
  tilldelning till en anslutning (en anslutning agerar för en extern leverantör, så den bedöms som
  en person), och en roll som värden definierar eller placerar själv.
- **En roll kan deklareras som systemägd.** Det är den enda form som får bära en reserverad
  nyckel, och en persons dörr nekar att placera någon i den. En roll sparas med sin innehavare,
  så den läses tillbaka som det den definierades att vara.

Ingenting som redan är placerat återkallas. `PERMISSIONS.md` får en kolumn som markerar varje
reserverad nyckel, så att det syns som en rad i den granskade diffen om en reservation tas bort.
Värden tar nu också det värde `permissions` som appen deklarerar och **nekar att registrera en
modul som det värdet utelämnar**, vilket stänger glappet där listan som en granskare läste inte
var listan som värden körde.

## Gravstenar vid återkallelse

Åtkomst dras tillbaka genom att en tupel får en **gravsten**: den behåller sin rad, får ett
`revokedAt`, och kontrollens genomgång hoppar över den. Ingenting raderar någonsin en tupel.

En tupel som en gång gav åtkomst är beviset för *varför* en åtkomst tilläts. Att radera den
förstör granskningsspåret precis där det behövs mest – en raderad rad kan varken visa att
åtkomsten återkallades eller att den någonsin gavs.

"Någonsin" betyder så länge som scopet finns. Att rensa bort är det enda som tar bort en tupel,
eftersom det tar bort hela databasen som projektionen bor i; det som överlever är
administratörsloggen, som aldrig sveps bort (kapitel 13).

Om en tupel lever är därför ett enda villkor som tillämpas likadant överallt: en tupel ger
åtkomst bara medan den **inte har gått ut och inte har återkallats**. Utgång och återkallelse
är syskon, inte separata mekanismer.

## Beslut bär bevis

```ts
type Decision =
  | { allowed: true; proof: RelationTuple[] }   // the chain that granted access
  | { allowed: false; checked: PermissionKey; node: Node };
```

Ett ja bär **alltid** kedjan som gav det. Ett ja utan förklaring går inte att uttrycka – det är
ett starkt påstående, och det är det som gör tre funktioner möjliga i stället för önsketänkande:
**förklara** ("varför ser den här användaren det här?"), **visa som användare** (rendera vilken
skärm som helst som vilken principal som helst, med verkliga beslut), och den
**behörighetsdiff** som en människa kan läsa och som kontrollpunkten vid merge läser.

Beviset följer också med. När en operation skickar en händelse stämplar kärnan på kuvertet vilka
behörigheter den kontrollerade och klarade, och – när jaet kom genom en befogenhetstilldelning
och inte genom en roll – en referens till den tupel som gav den. `explain` kan härleda kedjan på
nytt senare, men den kan inte få tillbaka *vilken* tilldelning som användes vid skrivningen om
tuplerna har ändrats sedan dess. Den pekaren är vad kuvertet behåller, så en ändring bär sitt
eget bevis på befogenhet.

## Nekanden registreras

Ett ja lämnar sitt spår på den händelse som det godkände. Ett nekande har ingen händelse att åka
med, så det fångas för sig: en rad i scopets tabell `_substrat_denials` med aktören,
behörigheten, noden, operationen, personifieringssessionen och tiden.

Det är det enda ögonblick då en aktörs avsikt och behörighetsmodellen synligt är oense, och ingen
annan logg vittnar om det – administratörsloggen registrerar ändringar, utkorgen registrerar
*tillåtna* ändringar.

Den mekaniska detaljen från kapitel 3 spelar roll här: eftersom ett nekande rullar tillbaka sin
operation skrivs raden **efter** rollbacken, som en egen skrivning. Bara ett *upprätthållet*
nekande registreras – ett som gick genom `assertAllowed` och därför bär den kontrollerade nyckeln
och noden. En moduls eget handkastade `PermissionDenied` är dess policy, bär ingen nyckel och
lämnas i fred.

## Delning vid körning

Allt ovan är administrativt. Samma befogenhetstilldelning har en andra författare, och det är
användaren och inte administratören: **`ctx.grant` och `ctx.revoke`**, anropade inifrån en
operation.

```ts
await ctx.grant(theirPrincipal, 'todo:read', { entityType: 'list', entityId: listId });
await ctx.revoke(theirPrincipal, 'todo:read', { entityType: 'list', entityId: listId });
```

Båda kräver en entitet och **delegerar** – anroparens eget beslut om den entiteten kontrolleras
igen, så du kan inte dela det du inte kan se. Båda är transaktionella med operationen: om den
rullas tillbaka gör delningen det också.

Det här är byggstenen för "dela den här posten med en person", och inget av alternativen är det.
En kant från `ctx.link` kan flyttas (`ctx.relink`) men aldrig tas bort, så den är ingen
återkallelse. Organisationsmedlemskap går att återkalla men är grovt – en hel organisation, inte
en post – och att skapa en organisation per domänrad för att få en återkallelse är ett känt
antimönster med ett ärendenummer kopplat till sig.

`demos/todo/src/module.ts` visar båda på en rad var, och är värd att läsa innan du designar
någon funktion för delning.

Samma demo visar regelns skarpaste följd. Att dela en lista med en adress som inte har gått med
än registrerar en inbjudan och köar ett e-postmeddelande i en transaktion. När personen går med
gör en **konsument** av join-händelsen om deras öppna inbjudningar till delningar. Det måste vara
en konsument och inte join-hanteraren, eftersom `ctx.grant` delegerar: personen som anländer har
ingenting på listan, så de kan inte ge sig själva tillträde. Konsumenten körs som en systemaktör,
och inbjudan som ägaren skrev är dess befogenhet.

## Delning med länk: befogenhet som hålls av en hemlighet

Att dela med en namngiven principal och att dela med den som har en länk är olika
tilldelningar. En **fullmakt** är den andra: en hemlighet anger ett delträd av entiteter, en
uppsättning behörigheter och en utgångstid. Plattformen sparar dess hash. Att byta in hemligheten
ger en fullmaktssession, och kontrollen registrerar fullmakten som aktören.

Den som skapade länken begränsar den med sin egen åtkomst **vid varje användning**. Om den som
skapade den förlorar åtkomst förlorar länken den också. En syskonpost, en odeklarerad nyckel eller
en kontroll för hela scopet förblir utom räckhåll. Återkallelse kontrolleras igen vid nästa
anrop, även för en session som skapades före återkallelsen. Läsningar av bilagor genom en fullmakt
använder samma entitetskontroll; uppladdningar och borttagningar genom en delningslänk nekas.

Hemligheten färdas i URL:ens fragment. Att hämta sidan skickar inte fragmentet till en server och
förbrukar inte länken, vilket spelar roll när e-postskannrar hämtar inbjudningar. Använd
fullmaktsytan i stället för att lägga en privilegierad API-token i en URL.

En fullmakt har tre lägen. **`act`** låter innehavaren agera på delträdet, som ovan. **`become`**
upprättar den autentiserade personens eget medlemskap eller binder dem till deras egen post,
vilket är vad en inbjudan är, och är ingen delegering av inbjudarens åtkomst till någon annans
post. **`bind`** binder en namngiven medlem som redan finns i scopet till en post, när deras egen
session visar upp den, och återkallas i samma transaktion som en avbindning av den posten eller
en radering av den medlemmen. [The permission reference](/concepts/permissions) (på engelska)
beskriver varje lägets gränser.

**En medlemsinbjudan behöver inte längre någon länk alls.** Den arkiveras i tenantens
identitetskatalog under sitt scope med den adress den anger, och dörren släpper in den person vars
utfärdare har verifierat den adressen (kapitel 3), med samma bedömningar som när en länk byts in:
utgång, tillbakadragande, engångsanvändning och att den inbjudna principalens innehav är oförändrat
sedan inbjudan skrevs. Den går ut efter 14 dagar om inte appen väljer bort det. Var en adress än
avgör identitet eller åtkomst genom en inbjudan måste utfärdaren intyga `email_verified: true`,
och en länk som anger en adress öppnas bara för en session vars utfärdare har verifierat samma
adress. Det nekar mer än tidigare, med avsikt: utan det kunde vem som helst registrera sig utan
verifiering och använda en vidarebefordrad länk.

## Behörighetsformer utvecklas med befintliga användare

Tänk dig en kundportal: varje person får en deklarerad uppsättning nycklar på sin egen kundpost.
Att ge de nycklarna bara när personen går med lämnar befintliga användare utanför när en senare
utgåva lägger till en.

En **form för entitetstilldelning** registrerar att personen innehar den deklarerade
uppsättningen. När scopet skapas, vid avstämning och vid lyft av en listad app fylls befintliga
innehavare på i begränsade genomgångar som kan fortsätta där de slutade. En nyckel som har
återkallats separat förblir återkallad: avstämningen skriver inte över dess gravsten. Att ta bort
en nyckel ur deklarationen lämnar befintliga tilldelningar kvar; att uttryckligen **pensionera**
den tar bort den från innehavarna. Behörighetsdiffen visar den skillnaden före driftsättningen.

En nyckel som skyddas av en form måste nå sin post genom den postens tilldelning. En förfaders
tilldelning kan inte av misstag bära den in i varje kundpost under sig. Det stänger glappet
mellan "alla har en kundpost" och "alla kan läsa varje kund".

Befogenhet mellan appar är ett tredje fall. En peer är en appidentitet, med de tilldelningar som
den mottagande appen deklarerat; den ärver inte en persons session. Kapitel 8 går igenom den
gränsen och dess avstängningsbrytare, och det nyare fallet bredvid den: en app som anropar en
annan som den inloggade personen.

## Kontrollpunkten för behörigheter

Nya behörighetsnycklar och rolldefinitioner är en av de två saker som en AI-agent aldrig får
godkänna själv. Mekanismen: varje app exporterar `MODULES` och `ROLES` från sin startdata,
`pnpm lint:permissions` renderar `demos/*/PERMISSIONS.md` från samma objekt, filen checkas in, och
CI renderar den igen med `--check`.

En vidgad roll kan alltså inte mergas utan att synas i PR-diffen som en tabell med nyckel →
beskrivning → vilka roller som har den. Filen har vuxit till att täcka varje sätt som befogenhet
delas ut på, inte bara roller: vilken nyckel varje operation kontrollerar, nycklarna som är
reserverade för en systemprincipal, de peers och delegeringar som en annan app har, nycklarna som
en leverantörsanslutning landar med, vilka entiteter som tar emot uppladdningslänkar, scopetyperna
med rollerna och nycklarna som var och en har, och nyckeln som varje operation på ett lager
anropas under. Att CI blir rött är det som gör läsningen omöjlig att hoppa över; det är inte i
sig godkännandet. En människa läser diffen.

---

**Nästa:** [Publicerade moduler, appar och sammansättning →](/sv/bok/07-engines-and-verticals)
