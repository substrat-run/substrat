---
description: "Hur den svenska upplagan översätter Substrats begrepp: en fast svensk form för varje ord, det engelska ordet du möter i koden bredvid, och det som står kvar på engelska."
---

# Ordlista

Den här listan bestämmer hur boken översätter plattformens begrepp. Varje begrepp har en
svensk form, och boken använder den överallt. Det engelska ordet står bredvid, för det är
det du möter i koden, i felmeddelanden och i den engelska dokumentationen.

Orden för det som driftsätts följer plattformens fem begrepp: scope, modul, app, lager och
beroende. Äldre engelska ord som *vertical* och *engine* finns kvar i kod och paketnamn,
men i löptext heter de app och publicerad modul.

## Det som står kvar på engelska

- **Allt som är kod.** Identifierare (`ctx.check`, `requestId`), behörighetsnycklar
  (`workorder:create`), kommandon (`substrat push`), paket- och API-namn
  (`@substrat-run/kernel`, `ctx.emit`), fält i manifestet och filsökvägar
  (`spec/model.ts`). De står i kodformat och översätts aldrig, så att du kan söka efter dem.
  En kommentar i ett kodexempel får översättas.
- **Namn på produkter och standarder:** Cloudflare, Workers, Durable Object, OIDC, MCP,
  SQLite, EPUB.
- **Felkoder och HTTP-statusar**, som `not_found` och `403`.
- **Ord som svenska utvecklare redan säger på engelska**, när inget svenskt ord är
  vedertaget: scope, tenant, worker, plugin, peer och principal. De böjs som svenska ord
  och skrivs utan kursiv: ett scope, scopet, scopes, scopen; en tenant, tenanten, tenanter;
  en worker, workern; ett plugin, pluginet.

## De fem begreppen

| Engelska | Svenska | Så används det |
|---|---|---|
| *scope* | scope | Enheten för data, isolering och behörighet: en databas som kör en transaktion i taget. *Home scope* heter hemscope, och ett scopes *type* är dess typ. |
| *module* | modul | Den enda sortens kod som någon skriver. Den deklarerar entiteter, operationer, händelser, behörigheter och migreringar. |
| *app* | app | Det som driftsätts: en uppsättning moduler i fasta versioner. Koden kallar det *vertical*, men boken säger alltid app. |
| *store* | lager | Data som hör till ett scope och ligger i ett objekt som plattformen driver, till exempel en graf, filer eller ett sökindex. Ett lager har en drivrutin (*driver*). |
| *dependency* | beroende | Den enda kanten mellan två appar. Båda apparna deklarerar den. |

Arkitekturens *layer* heter **skikt** (de tre skikten), så att det aldrig krockar med lager.

## Ord som stöder dem

| Engelska | Svenska | Så används det |
|---|---|---|
| *tenant* | tenant | Kundföretaget, gränsen för isolering och fakturering. Aldrig "hyresgäst". |
| *door* | dörr | Den enda vägen in i en app eller ett scope. |
| *contract* | kontrakt | Det en app erbjuder över ett beroende. |
| *master* | huvudapp, ägare | Den app eller modul som äger ett faktum. Är det en app heter den huvudappen; i allmänhet, och när det är en modul, ägaren. |
| *major* | huvudversion | Gränsen inom vilken allt bara ändras genom tillägg. |
| *worker* | worker | Appens kod utanför scopen. Den har inget eget tillstånd. |
| *plugin* | plugin | En app med ett beroende på sin värdapp. |
| *engine*, *published module* | publicerad modul | En modul som publiceras för återanvändning. Gäller överallt, också i rubriker: aldrig "motor". Katalogen `engines/` behåller ordet. |
| *connector* | koppling | En modul med en nätverksdel: Fortnox-kopplingen. |
| *connection* | anslutning | En tenants anslutning till en extern leverantör, med dess nycklar. |
| *driver* | drivrutin | Koden bakom ett lager. |
| *edge* | kant | Ett beroende mellan två appar, som dashboarden visar hälsan för. |
| *person contract* | personkontrakt | Frågan som ett plugin ställer till appen som äger personerna. |
| *entitlement* | rättighet | En tenants licens för en nyckel, med plan, kvot och utgångsdatum. |

## Kärnan, händelser och behörigheter

| Engelska | Svenska | Så används det |
|---|---|---|
| *kernel* | kärnan | |
| *operation* | operation | Anropas som `modul/namn`, till exempel `workorder/create`. |
| *handler* | hanterare | |
| *entity* | entitet | |
| *event* | händelse | |
| *outbox* | utkorg | Händelsen skrivs till utkorgen i samma transaktion som ändringen. |
| *consumer* | konsument | En moduls hanterare för en annan moduls händelse. |
| *executor* | utförare | |
| *platform intent* | plattformsuppdrag | En begäran om att plattformen ska göra något åt scopet. |
| *the spine* | ryggraden | Kärnans egna tabeller, `_substrat_*`. |
| *harness* | kringkod | Kod i workern som inte är modulkod: servern, startdatan (*seed*), HTTP-rutterna och testerna. |
| *payload* | nyttolast | En fyllig nyttolast (*fat payload*) bär allt mottagaren behöver. |
| *migration* | migrering | |
| *invariant* | invariant | |
| *state machine*, *lifecycle* | tillståndsmaskin, livscykel | |
| *dead letter* | obeställbar | En händelse som ingen kan ta emot är obeställbar. |
| *retry* | nytt försök | |
| *permission* | behörighet | |
| *permission key* | behörighetsnyckel | Nyckeln själv står i kodformat: `workorder:create`. |
| *role* | roll | |
| *grant*, *revoke* | tilldela, återkalla | Substantivet är tilldelning. |
| *principal* | principal | |
| *capability link* | fullmaktslänk | En hemlig länk med avgränsad behörighet över en del av datan. |
| *delegated call* | delegerat anrop | Ett anrop som en app gör som den inloggade personen. |
| *ceiling* | tak | Det mest som ett delegerat anrop får göra: personens behörighet och det som delegerades. |
| *peer* | peer | Peer-app, peer-anrop. |
| *export*, *import* | export, import | |
| *watermark* | läsposition | Var konsumenten är i strömmen. |

## Anrop och identitet

| Engelska | Svenska | Så används det |
|---|---|---|
| *request* | anrop | Ett HTTP-anrop. |
| *call* | anrop | Samma ord som för *request*. Svenskan skiljer inte på dem, och boken behöver inte heller göra det. |
| *request id* | anrops-id | I koden `requestId`. |
| *sign in* | logga in | *Signed-in person* är den inloggade personen. |
| *issuer* | utfärdare | Den OIDC-tjänst som loggar in personen. |
| *invite* | inbjudan | |
| *hostname* | värdnamn | |
| *router* | routern | Plattformens router. En apps *routes* är rutter. |
| *query* | fråga | En SQL-fråga. |

## Driftsättning och drift

| Engelska | Svenska | Så används det |
|---|---|---|
| *deploy* | driftsättning, driftsätta | |
| *release* | utgåva | |
| *preview* | förhandsversion | |
| *promote* | lyfta | Lyfta en version till produktion. |
| *admission*, *admitted* | godkännande, godkänd | Om en version över huvud taget får köras. |
| *channel* | kanal | Appens enda kanal heter `prod`. |
| *fork* | fork | En kopia av ett scopes data, bunden till en ny version. |
| *frontier* | front | Den senaste migrering som ett scope har tillämpat. |
| *rewind*, *PITR* | tillbakaspolning | Att spola tillbaka ett scopes data till ett bokmärkt ögonblick. |
| *environment*, *production* | miljö, produktion | |
| *repository* | kodförråd | |
| *rollback* | återställning | |
| *reap*, *fence* | rensa bort, spärra | Ett scope som rensats bort lämnar en gravsten (*tombstone*) i katalogen. |
| *hosted* | driftad | Den driftade plattformen, i motsats till den lokala adaptern. |
| *diff* | diff | Behörighetsdiffen och migreringsdiffen som en människa läser. |
| *snapshot*, *copy* | ögonblicksbild, kopia | |
| *control plane* | kontrollplan | |
| *directory* | katalog | Kontrollplanets databas över tenanter och scopes. |
| *dashboard*, *console* | dashboarden, konsolen | |
| *schedule* | schemaläggning | Det en modul deklarerar för återkommande arbete. |
| *job* | jobb | Arbete som en operation startar och som körs i omgångar (*passes*). |
| *delivery broker* | leveransmäklare | Objektet per tenant och app som äger leveransen av händelser. |
| *sweep*, *pass* | svep, genomgång | |
| *sweeper* | svepare | Scope-sveparen i appen och plattformens svepare. |
| *roster* | förteckning | Scopen som en scope-svepare känner till. |
| *alarm* | larm | |
| *clock* | klocka | |
| *trace*, *log line* | spår, loggrad | |
| *sampled* | stickprov | Trafik är stickprov; ett antal från stickprov är en uppskattning. |
| *finding* | fynd | Ett problem med en livscykel. Sidan heter Findings i dashboarden. |
| *egress* | utgående trafik | |
| *audit log* | granskningslogg | |
| *lake* | datasjö | I löptext oftast bara sjön. |
| *metering*, *billing* | mätning, fakturering | |
| *meter*, *counter*, *gauge* | mätare, räknare, nivåmätare | |
| *billing basis* | fakturaunderlag | |
| *rate card*, *markup* | prislista, påslag | |
| *edition* (of this book) | upplaga | |

## Skrivregler

- Du-tilltal, aktiv form och korta meningar.
- Kort tankstreck med mellanslag ( – ), aldrig långt.
- Decimalkomma och mellanslag som tusentalsavgränsare i löptext: 1,5 och 10 000. I kod står
  talen som i koden.
- Datum skrivs 20 november 2026.
- Rubriker har stor bokstav bara på första ordet.
- Ett engelskt ord från listan ovan är ett svenskt ord i den här boken. Det står utan
  citattecken och utan kursiv.
- En länk till en sida som bara finns på engelska säger det: sidan heter som den heter
  på engelska.
