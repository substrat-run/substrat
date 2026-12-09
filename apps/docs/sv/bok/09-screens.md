# 9. Skärmar

Varje kapitel hittills har stannat vid API:et. Det här är dess andra sida: vad en persons
webbläsare pratar med, och vad plattformen tillhandahåller och inte tillhandahåller för att rita det.

Den korta versionen har inte ändrats sedan första upplagan. **Substrat har ingen åsikt om ditt
gränssnitt.** En apps deklarerade modell är kontraktet, plattformen serverar den över HTTP, och
allt som talar HTTP kan vara framsidan: React, Vue, Svelte, ren HTML, en mobilapp. Ingenting i
kärnan, de publicerade modulerna eller `substrat push` vet vilket.

Det som har ändrats är att "ingen åsikt om gränssnittet" inte längre betyder "ingenting för
gränssnittet". Plattformen publicerar nu en liten uppsättning webbkomponenter för de delar av en
affärsapps skärmar som är svåra och likadana överallt. Den ritar sina egna två konsoler med dem,
vilket är det som håller dem ärliga. De är valfria, ett element i taget.

## Vad webbläsaren pratar med

En driftsatt apps worker serverar tre saker till en webbläsare, alla från samma ursprung.

**Appens egna filer.** Om appen har en `app/` deklareras dess byggresultat i
`substrat.runtimeNeeds.assets`, med byggkommandot bredvid. Plattformen serverar de byten som
statiska tillgångar, verifierade genom sin innehållsadress. En app som har en `app/` och inte
deklarerar den serverar sitt API och svarar 404 på `/`, med varje lokal spärr grön, och det är
därför `substrat push` nekar den kombinationen.

**Inloggningsdörren.** Kapitel 3 följer ett anrop genom `workerDoor`. Från webbläsarens sida är
det tre rutter: inloggningsrundan på `/api/auth/*`, `/api/me` för att fråga vem som är inloggad,
och `/api/claim-owner` för ägarplatsen. `/api/me` svarar med personen när inloggningen är bunden
till en. När den inte är bunden till någon svarar den `needs-setup` om ägarplatsen fortfarande är
ledig, och `401` om platsen är tagen. En skärm bör skilja de tre åt: "ställ in den här appen" är en
annan sida än en inloggningsknapp, och en app får inte erbjuda en inloggning som inte skulle binda
någon.

**De deklarerade operationerna**, monterade av `mountOperations` i tre former utan någon extra
deklaration. De serveras som REST-rutter med en `openapi.json`, som en MCP-server på `/api/mcp`,
och som en API-referenssida på `/api/docs`. Den sidan och dess renderare är paketerade och
självdriftade, och den läser specifikationen genom appens befintliga session. Den erbjuder appens
händelsekontrakt bredvid HTTP-API:et, ett dokumentbyte bort, så det som en konsument av appens
händelser tar emot går att läsa där dess rutter finns.

## Den genererade klienten

Webbläsaren skriver inte heller anrop för hand. En app som anger `substrat.client` i sin
`package.json` får `app/src/api.generated.ts`, genererad från `spec/model.ts` och hållen till den
av en `--check` i CI. Allt i den är fakta som modellen redan anger: entitetsgränssnitten, sökvägarna
och metoderna, begärandekropparna, vandringen längs en sidindelad läsnings `Link`-huvud.

Två detaljer spelar roll för skärmar.

- **En sidindelad läsning tar `limit`, `order` och `sort`, där `sort` är typad till läsningens
  sorterbara kolumner.** En sortering på en kolumn utan index bakom sig kompilerar inte. Det är det
  som låter en tabell driva en riktig fråga i stället för att sortera den enda sida den redan har.
- **Ett fel som inte är JSON är fortfarande ett `ApiError`.** En HTML-felsida från en proxy brukade
  dyka upp som ett `SyntaxError` ur `res.json()`. Nu bär den en status som vilket annat fel som
  helst, och ett problemdokuments `type` länkar till en sida som förklarar dess kod (kapitel 15).

Det som förblir handskrivet bredvid klienten är bara det som modellen inte deklarerar: vilken person
ett anrop görs som, och hur dina skärmar visar ett fel.

## Varför webbkomponenter

Att vara fri från ramverk är poängen, inte en kompromiss. En apps skärmar kan vara React i dag och
något annat nästa år, och en skärm som en modell genererar kan vara skriven i vad modellen än
sträckte sig efter. En komponent som bara ett ramverk kan bära skulle göra det valet åt appen, och
plattformen har inget med att göra det.

Så `@substrat-run/elements` är [Lit](https://lit.dev) på [Web Awesome](https://webawesome.com)s
fria kärna. Webbläsaren kör dem, inte ditt ramverk. Varje ramverk stavar bara de tre sorternas
indata olika:

- **attribut**, strängar och booleska värden: `selectable`, `page-size="50"`;
- **egenskaper**, allt annat: `columns`, `source`, `actions`, `query`;
- **händelser**, DOM-händelser med en `detail`: `sub-query-change`, `sub-action-done`.

De stylas bara genom Web Awesomes `--wa-*`-tokens. Ett tema är en lista med värden, och hela appen
följer det, i ljust och i mörkt, utan någon fork av komponenterna. Ett team som redan har
designtokens mappar sina egna på dem.

**Importera varje element från sin egen undersökväg.** Ett element registrerar sig självt och
importerar sina Web Awesome-komponenter som en sidoeffekt, så en paketerare kan inte skaka bort ett
oanvänt från paketets rot. Att importera avataren från roten skickade med entitetstabellen också,
84 KB gzippat mot 27 KB för bara avataren. `import '@substrat-run/elements/user-menu'` tar med menyn
och avataren som den ritar, och ingenting annat.

## De svåra delarna, namngivna

Elementen finns för en bestämd lista med problem. Vart och ett av dem är lätt att få nästan rätt
och fel på ett sätt som visar sig månader senare.

- **Att skilja tillstånd åt.** En `403` är en mur med en förklaring, inte en tom lista. "Inga
  träffar" är ett annat meddelande än "ingenting här", och det är också en lista som inte har laddats
  än eller vars läsning misslyckades: ett tomt läge är ett påstående om data, och inget av de
  fallen är ett skäl att göra det. En åtgärd som nekas behåller sina rader på skärmen i stället för
  att tömma dem.
- **Att läsa en lista ordentligt.** Sortering, filtrering, sökning och sidindelning sker på
  servern, och sidindelningen förblir en vandring längs en nyckelmängd, så att en insättning eller en
  radering någon annanstans inte förskjuter en sida och får en rad att försvinna eller upprepas,
  som en offset skulle. Det håller så länge en rads sorteringsvärde ligger still mellan sidorna: en
  rad vars sorterade kolumn ändras mitt i vandringen kan hoppas över eller ses två gånger, beroende
  på åt vilket håll den flyttade. En vandring sorterad på id påverkas inte. Markören (kapitel 4) bär
  bara positionen; den fryser inte raderna.
- **Inaktuella vyer.** När en åtgärd finner sin rad ändrad eller borta (`409` eller `404`) läser
  tabellen vyn igen i stället för att visa det den mindes.
- **Vem som är inloggad.** En sessionsläsning per sida, delad av varje element på den. Ingenting
  visar "Sign in" för någon som är inloggad och bara inte har lästs in än, och att gå offline ser
  inte ut som att logga ut.
- **Tangentbord, skärmläsare, smala skärmar.** Allt som ett drag kan göra har ett tangentbordssätt
  eller en knapp, varje flytt annonseras, och kolumner viker undan i en deklarerad ordning när ramen
  får slut på plats.
- **Ord på ditt språk.** Varje ord som ett element visar eller annonserar kan bytas ut. Det slås upp
  från elementets egna etiketter, sedan komponentbibliotekets översättningsregister för sidans
  språk, sedan engelska. Tavlans test kör varje tillstånd som ett tangentbord når med varje etikett
  utbytt, och nekar all engelska som blir kvar.

Inget av det handlar om utseende, och allt handlar om glappet mellan det API:et vet och det skärmen
påstår.

## Tabellen läser med en fråga

`<sub-entity-table>` är elementet som de flesta skärmar börjar med. Den ritar inte en fast sida med
rader. Den ritar vad dess källa än svarar för en fråga, och ändrar frågan när en person sorterar,
filtrerar, söker eller bläddrar:

```ts
import '@substrat-run/elements/entity-table';
import { api } from './api.generated';

table.source = {
  read: ({ sort, order, limit }) => api.myLists({ sort, order, limit }),
  follow: (next) => api.follow(next),
};
table.columns = [
  { key: 'name', label: 'List', sort: 'name' },
  { key: 'created_at', label: 'Created', kind: 'relative', sort: 'created_at' },
];
```

Källan är vilket objekt som helst med den formen, en `read` som tar en fråga och en `follow` för
`next`-länken. Den behöver inte den genererade klienten eller ett Substrat-API, men med båda stämmer
typerna hela vägen.

**Frågan hamnar i URL:en.** `queryToParams` och `queryFromParams` skriver den och läser tillbaka
den mot en tillåtelselista, så ett okänt värde i en inklistrad länk faller tillbaka på tabellens
standard i stället för att ge en trasig skärm. Sidmarkören är ogenomskinlig, så den hålls utanför
URL:en. Elementen rör aldrig URL:en själva: sidan äger sin routning, och tabellen rapporterar bara
att dess fråga ändrades.

Runt den kärnan är allt valfritt, och en tabell som inte sätter något av det beter sig som en
vanlig lista:

| Del | Det en person får |
|---|---|
| Vyer, filter, sökning | Namngivna vyer, likhetsfilter, en sökning avgränsad till de vyer den täcker |
| Kolumnväljare | Visa, dölja och ordna om kolumner, med drag eller med knappar som behåller fokus; layouten sparas per webbläsare eller per konto |
| Markering | Shift-intervall, cmd/ctrl-klick, markera alla, Escape, en markering som överlever ett sidbyte |
| Rader som folk arbetar i | Öppna rad, rörligt fokus, laddning vid rullning, snabbmenyer, drag med regler för släpp, långtryck på pekskärm |
| Nästlade rader | Lata barn, omladdning per rad, roller för trädrutnät |

En cell typas med `kind` (`money`, `date`, `badge` och resten) för ett värde som bara behöver
formateras, ritas av Lit med `render`, eller **monteras** som ett light-DOM-element som ditt
ramverk renderar in i, så att en React-komponent kan äga en cell och din sidas CSS fortfarande
gäller inuti den.

## En tavla är en livscykel som du kan dra

`<sub-kanban>` ritar kort i kolumner, en kolumn per tillstånd, som flyttas med drag eller med
tangentbordet. Det är det enda elementet vars regler kommer direkt ur en moduls invariant, och det
gör det värt ett eget avsnitt.

Tavlan ställer en fråga till skärmen, `canDrop(card, from, to)`, och det rätta svaret är
livscykelns egen övergångstabell: samma tabell som appens modell deklarerar och som
`assertTransition` upprätthåller (kapitel 4). Medan ett kort hålls tonas kolumner som det inte kan
flyttas till ned, och den som ligger under det säger varför. Så skärmen visar regeln innan personen
bryter den, och operationen nekar fortfarande om de hittar en annan väg.

Sparandet är optimistiskt, med ärliga fel. Tavlan visar flytten direkt, markerar kortet som
upptaget medan `move` körs, och lägger tillbaka det om operationen nekar. En kolumngräns visar
"2 / 3" och varnar vid gränsen, och en strikt kolumn nekar det kort som skulle ta den över. Vägen
med tangentbordet är komplett: mellanslag plockar upp ett kort, pilar flyttar det förbi kolumner
som nekar det, Escape avbryter, och varje steg annonseras.

## En konversation och en kontomeny

**`<sub-assistant>`** ritar en konversation med en assistent: utskriften och rutan att skriva i,
ingenting runtom. Den läser från en `AssistantModel`, som vilken källa som helst kan mata. Källan
kan vara assistentmodulens numrerade logg från kapitel 7, eller något annat med samma form.
Dashboardens Ask ritas genom den. Elementet laddar ingen egen Web Awesome-komponent, så det kostar
lite på en sida som inte har några.

**`<sub-user-menu>`** är kontomenyn som Web Awesome saknar: avataren, appens egna poster i
platser, sedan "Switch user" och "Sign out", som den äger eftersom den känner dörrens rutter.
Utloggad ritar den "Sign in". Före den första sessionsläsningen ritar den en tom cirkel i stället
för en gissning. Dess `account-url` är dit en person går för att se varje app de hör till, vilket
en app inte kan lista själv (kapitel 8): autentiseringsserverns egen kontosida.

## Plattformen ritar sina egna konsoler med dem

Kunddashboarden och personalens konsol ritas båda med Web Awesome och elementen, varje kontroll och
varje tabell. De delade omslagen bor i `packages/ui`, och dess tema mappar Web Awesomes tokens på
plattformens egna, ljust och mörkt.

Det är inte husstädning. De två apparna är entitetstabellens största användare, och en sortering, ett
filter eller en kolumnväljare som är fel där är fel på en skärm som någon använder varje dag.
Dashboarden är också beviset för smala skärmar: under en surfplattas bredd blir dess sidofält en
låda och dess tabeller staplas, med varje värde märkt där rubrikraden inte längre kan säga vad det
är.

Samma paket är där en genererad app börjar. `packages/portal-starter` är ett litet appskal, Lit
ovanpå elementen, med teman, en användarmeny, hash-routning och en entitetstabell. Byggstudion
kopierar det som referens, och det kompileras på varje pull request så att kopian inte kan ruttna.
Att göra-referensens app är React 18 med samma element, vilket är beviset för att påståendet om
ramverksfrihet håller i praktiken.

## Filer på en skärm

En fil är det enda som en skärm inte kan hämta med ett JSON-anrop, och två detaljer följer av det.

En driftsatt worker serverar en fil **som den inloggade personen**.
`workerDoor({ attachments: true })` monterar `GET /api/attachments/:id`, som strömmar filen och
svarar på ett byteintervall, och `DELETE` bredvid. Ett id som inte namnger någon fil ger `404`, och
en läsning av en fil som personen inte får läsa ger samma `404`, så rutten avslöjar inte att filen
finns. Nekandet registreras ändå. Svaret härdas innan något kan gå fel: `nosniff`, en
innehållspolicy med sandlåda, ingen cachning, och alltid `Content-Disposition: attachment`. Ett
mediaelement struntar i dispositionen, så `<audio src>` spelar filen medan en navigering till den
sparar den i stället för att rendera den.

Där en sessionscookie inte följer med, som ett `<audio>`-element på ett annat ursprung, en länk i
ett mejl eller en fil som ett MCP-verktyg returnerar, skapar en operation en **nedladdningslänk**:
en URL som läser en fil, som den som skapade länken, tills den går ut. Kapitel 4 går igenom båda
sorternas länkar från operationens sida.

## Vad som inte finns här

- **Plattformen genererar ingen skärm åt dig.** Byggstudion skriver skärmar, som en person skulle
  göra. Plattformen serverar dem och tillhandahåller delarna ovan.
- **Ett plugin kan inte leverera skärmar in i appen det hör till.** Kapitel 8 lämnade det öppet,
  och det är fortfarande öppet.
- **Elementen är `0.x`.** En mindre utgåva kan ändra ett elements attribut eller platser.
- **Bara React 18 körs i det här kodförrådet.** De andra ramverkens stavningar är hur vart och ett
  behandlar vilket anpassat element som helst. Ingenting här kör Vue, Svelte eller Angular.

[Building screens](/elements/) (på engelska) är där referensen börjar, med
[framework use](/elements/frameworks), [theming](/elements/theming) och
[element reference](/reference/elements), vars demos körs live på data i minnet.

---

**Nästa:** [En driftsättnings liv →](/sv/bok/10-one-deploy)
