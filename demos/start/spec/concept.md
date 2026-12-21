Status: approved v0.3, v0.4 for review · Last updated: 2026-12-10 · v0.2 approved by the owner 2026-12-09; v0.3 records what the build decided (own turn table, section 9b); v0.4 adds forgetting the conversation, which the owner asked for 2026-12-10 (section 7)

# Start: dialogen på hemsidan

Arbetsnamn på vertikalen: **start**. Den ligger i Substrats repo som `demos/start`, en demo bland de andra (ägarens beslut 2026-12-10; först var tanken ett eget privat repo).

**v0.2:** godkänd med två ändringar. Dialogen ligger på själva hemsidan, www.substrat.net, och hemsidans statiska sidor serveras av samma vertikal (avsnitt 9a). Turnstile prövas och tas bort om det står i vägen. Övriga förslag är beslutade som de stod.

---

## 1. Vad vi bygger och vem som använder det

Hemsidan frågar besökaren "Hur jobbar ni i dag?". En AI intervjuar besökaren i fem eller sex frågor och skriver samtidigt ett **utkast till specifikation** av deras system, på deras eget språk. Bredvid utkastet växer en **skiss** av skärmen med deras egna ord. Besökaren kan ändra i utkastet, dela det med en kollega och, när de vill gå vidare, logga in med **dashboardens inloggning** och ta över utkastet.

Ingen behöver logga in för att få ett utkast. Inloggningen kommer först när utkastet ska sparas och byggas.

De som berörs:

- **Besökaren**, anonym, en företagare eller verksamhetsansvarig.
- **Kollegan**, som fått en länk till utkastet och ska läsa det.
- **Den inloggade personen**, alltså besökaren efter att ha loggat in via dashboarden.
- **Assistenten**, AI:n som ställer frågorna och skriver utkastet.
- **Vi på Substrat**, som behöver se att dialogen fungerar och vad den kostar.

Vertikalen installeras hos en enda tenant, Substrat själva. Den har ett enda scope för alla dialoger.

## 2. Det som rör sig genom systemet

Det som rör sig är **dialogen**, och utkastet som den skriver.

Dialogens steg:

```
öppen ──► utkast klart ──► övertagen
   │            │
   └────────────┴──► utgången   (ingen tog över den inom 30 dagar)
```

- En dialog startar i läget **AI** eller **guidad**. I det guidade läget är frågorna fasta och utkastet fylls från mallar, utan modell. Vilket läge det blir bestäms när dialogen startar, av gränserna i avsnitt 5.
- En AI-dialog kan **gå över till guidad** mitt i samtalet, om dygnstaket nås eller turerna tar slut. Den kan aldrig gå åt andra hållet.
- **Övertagen** kan bara nås genom att någon loggar in, och bara en gång. Ett övertaget utkast kan inte tas över igen av någon annan.
- **Utgången** är slutläget för en dialog som ingen tog över. Den rensas.

Utkastet har fem delar, samma som på hemsidan:

1. **Så jobbar ni:** kunder, ärenden och stegen ett ärende går igenom.
2. **Vem gör vad:** roller, och vem som ser vad.
3. **Det som måste hålla:** till exempel att skickade fakturor är låsta och att historiken sparas.
4. **Kopplingar:** till exempel Fortnox, BankID och kalendrar.
5. **Nästa år:** vad besökaren tror ändras, och hur systemet växer då.

Varje ändring i utkastet, från assistenten eller besökaren, sparas som en ny händelse. Historiken visar alltså hur utkastet växte fram. Det är samma löfte som sidan ger kunderna.

## 3. Vad som redan finns och vad som är vårt

**Gratis från kärnan:** tenants och scopes, behörigheter med spårbara beslut, en händelselogg på varje ändring, migreringar, arkiv och papperskorg med automatisk rensning, samt routerns begränsning av anrop per tenant och per IP-adress.

**Motorer vi använder:** inga. Samtalet ligger i vertikalens egen tabell (`start_turer`), beslutat av ägaren 2026-12-09.

- **Varför inte `engine-assistant`:** den kan inte radera en enskild besökares tråd från ett schema, och en dialog som ingen tar över ska raderas efter 30 dagar. Den kan inte heller flytta en tråd till den som tar över utkastet. Det som saknas på plattformen för att använda den här står i plattformsärendet substrat-run/substrat#4230.
- **Samma skydd ändå:** turerna är en numrerad lista som bara växer. Besökaren skriver sin sida med besökarens nyckel, och assistentens sida skrivs med en nyckel som bara ett systemkonto har, och bara när en besökartur väntar. Modellen kan inte skriva i besökarens namn, och besökaren kan inte skriva i assistentens.

**Plattformsdelar vi använder:**

- **Plattformens modellvärd** i `@substrat-run/vertical-host`. Den gör modellanropen med plattformens egna nycklar och prissätter varje anrop. Den frågar också en **vakt** innan ett anrop går iväg, och där sitter dygnstaket i avsnitt 5.
- **Inloggningen** sker via samma OIDC-utgivare som dashboarden. Vertikalen är en vanlig så kallad relying party, och kopplingen från inloggad person till principal sköts av `vertical-auth`.

**Motorer vi inte behöver:** assistant (se ovan), workorder, invoicing, booking, protocol, absence och metering. Kostnaden räknar vi själva i en liten tabell, eftersom vakten behöver svaret direkt.

**Vårt eget, nivå 3:** dialogen, utkastet och dess fem delar, skissen, frågorna, mallarna för det guidade läget, gränserna, delningslänken, övertagandet, och skärmarna.

**Saknas på plattformen och måste byggas:**

1. **Robotskydd.** Det finns ingen Turnstile i repot. Kontrollen görs av vertikalens yttre lager när en dialog startar, inte av modulkoden. Anropet till Cloudflares kontroll är ett utgående anrop som vertikalen måste deklarera. Lokalt används Cloudflares testnycklar. Om integrationen står i vägen tas den bort och det sägs öppet. Den är inte ett krav. **Byggt och avstängt:** kontrollen finns i vertikalens yttre lager, men ägaren sköt upp Turnstile 2026-12-09 (avsnitt 9b).
2. **En väg in till studion.** Studion startar redan från en godkänd `spec/concept.md`, men det finns ingen hostad väg där dashboarden skapar en ny app från en specifikation som kommer utifrån. Den är ett separat plattformsarbete. Tills den finns leder ett övertaget utkast till ett bokat samtal, se avsnitt 9.

Är det här rätt verktyg? Ja för dialogen. Den har en verklig behörighetsfråga, nämligen att besökare A aldrig får se besökare B:s utkast, och den har en historik som är själva poängen. Hemsidans **sidor** har ingen sådan fråga. De förblir statiska filer, men serveras som vertikalens egna statiska filer så att dialogen och sidorna delar adress, se avsnitt 9a.

## 4. Vem som nekas vad

Det här är det viktigaste avsnittet.

| Vem | Får | Får inte |
|---|---|---|
| **Besökaren**, anonym | Starta en dialog. Svara. Läsa och ändra **sitt eget** utkast. Skapa en delningslänk. | Läsa någon annans dialog eller utkast. Skriva assistentens svar. Se kostnader eller räknare. |
| **Kollegan med länk** | **Läsa** just det utkastet, tills någon tar över det. Då slutar länken gälla. | Ändra, svara, ta över eller se dialogen bakom utkastet. |
| **Inloggad person** | Ta över ett utkast som hen själv skrivit, och därefter läsa och ändra **sina** övertagna utkast. | Ta över någon annans utkast, eller ett utkast som redan är övertaget. Se andras utkast. |
| **Assistenten**, systemkonto | Skriva sin sida av samtalet och fylla i utkastet. | Göra något utanför en dialog som besökaren har öppnat. Kontot hålls av ingen människa. |
| **Substrat-personal** | Se räknare: dialoger per timme, läge, kostnad per dygn och antal övertagna utkast. | Läsa samtal eller utkast. Detta är ett öppet beslut, se avsnitt 9. |

**Hur besökare A skiljs från besökare B.** Alla anonyma besökare delar ett och samma konto, `besökare`, på samma sätt som shop-demots `public`. Det som skiljer dem åt är en **hemlig dialognyckel** som skapas när dialogen startar. Den ligger i besökarens webbläsare och sparas bara som en hash hos oss. Varje operation kräver både rollens behörighet och rätt nyckel för just den dialogen. Delningslänken är en **annan** nyckel som bara ger läsrätt.

Det här är det bärande skyddet, och testet i avsnitt 8 bevisar det: en annan besökares nyckel ger "finns inte" i varje operation. Ett tillfälligt konto per dialog vore bättre, för då gör plattformen jobbet i stället för vår egen kontroll. Det går inte i dag; vad som saknas står i substrat-run/substrat#4230, och ägaren valde den egna kontrollen tills det finns.

**Pengar:** ingen besökare ser några belopp. Kostnaden per dygn syns bara för personal.

**Andra kunders uppgifter:** ingen ser någon annans utkast. Det gäller före inloggningen, efter inloggningen och för den som har en länk.

## 5. Pengar, gränser och godkännanden

Ingen faktura och inget kvitto kommer ut ur vertikalen. Pengarna som rör sig är **vår modellkostnad**, och den hålls kort av gränser. Varje modellanrop rapporteras också till plattformen, som för andra appar, och hamnar på det team som äger installationen.

Gränserna, i den ordning de kontrolleras:

| Gräns | Värde | Vad som händer när den nås |
|---|---|---|
| Anrop per IP och tenant | routerns standard | Anropet nekas med 429. Detta finns redan. |
| Robotskydd vid start | Turnstile, **uppskjutet** (9b) | Avstängt tills ägaren slår på det. Då startar dialogen inte om kontrollen inte går igenom. |
| Dialoger per besökare och dygn | 3, beslutat | Dialogen startar i **guidat** läge. |
| **AI-dialoger per timme** | **50**, beslutat | Dialog nummer 51 startar i **guidat** läge. |
| Kostnadstak per dygn, i kronor | 200 kr, avsnitt 9 | Vakten säger nej, och pågående dialoger går över till guidat läge. |
| Pris på anropet | modellen måste finnas i prislistan | En modell utan pris anropas aldrig, och ett svar som kommer tillbaka utan pris används inte. Dialogen går över till guidat läge. |
| Turer per dialog | 12 | De sista frågorna ställs guidat, och utkastet blir klart ändå. |
| Längd per svar | ett tak på antal tokens | Svaret kortas av. |

**Ingen gräns visar ett felmeddelande.** Det guidade läget har samma frågor och samma utkastmall, och besökaren får alltid ett utkast. Därför kan gränserna sättas snålt.

Räknaren för 50 per timme ligger i dialogens eget scope och räknas upp i samma transaktion som startar dialogen. Eftersom scopet behandlar ett anrop i taget blir räkningen exakt, även när många startar samtidigt.

**Godkännande:** ett utkast kan bara tas över av någon som både är inloggad och har dialognyckeln. Övertagandet sker en gång och kan inte ångras av någon annan.

## 6. Roller, konton och tenants

| Roll | Vem |
|---|---|
| `besökare` | Det delade anonyma kontot. Alla operationer kräver dessutom dialognyckeln. |
| `länkläsare` | Delningslänken. Ger bara läsrätt till ett utkast. |
| `utkastägare` | Den inloggade personen. Rätten gäller bara de utkast hen har tagit över. |
| `assistent` | Systemkontot som skriver AI:ns sida och utkastet. Nyckeln markeras så att bara systemkonton kan hålla den. |
| `start-personal` | Substrats personal. Ser bara räknarna. |

**Två tenants, alltid.** I produktion finns bara en installation, hos Substrat. Testet har ändå en andra tenant, `acme`, med en egen installation och egna dialoger. Den finns för att angripas: ingen i `acme` får se något hos Substrat, och tvärtom.

## 7. Det vi sparar

| Tabell | Fält | Kommentar |
|---|---|---|
| **dialog** | id, startad, läge (AI / guidad), status, språk (sv / en), antal turer, varför den gick guidad, hash av dialognyckeln | Själva samtalstexten ligger i **turer**, inte här. |
| **turer** | dialog, nummer, vem (besökare / assistent / guide), texten, när | Besökarens text. Raderbar. En lista som bara växer. |
| **utkast** | id, dialog, titel, de fem delarna (strukturerat), skissdata, version, hash av delningsnyckeln, delad, övertagen av, övertagen, går ut | **Titeln** kommer från besökarens svar om bransch eller företagsnamn. Rollnamn, steg och kunder i skissen kommer från besökarens egna ord i delarna. Allt sådant är text från besökaren. |
| **timkvot** | timme, antal AI-dialoger, antal guidade | Nyckeln är timmen. Det är ingen entitet. |
| **dygnskostnad** | dag, kostnad i USD och i kronor (strängar), antal anrop | Fylls i från modellvärdens prissatta rader. Ett anrop utan pris räknas aldrig; det nekas. |
| **besökarkvot** | hash av besökaren, dag, antal dialoger | Hashen är IP-adress plus ett salt som byts varje dygn. Raderna rensas efter två dygn. Ingen IP-adress sparas. |

Allt besökaren skriver räknas som text som kommer utifrån, och kan innehålla personuppgifter eller ett företagsnamn. Det markeras så att det kan raderas och aldrig behandlas som betrodd text.

**Rensning:** en dialog som ingen tagit över läggs i papperskorgen efter 30 dagar och raderas ett dygn senare med kärnans rensning, tillsammans med sina turer och sitt utkast. Ett övertaget utkasts samtal raderas inte.

**Glömma samtalet:** besökaren kan när som helst välja "Glöm samtalet" och bekräfta det. Då raderas dialogen, dess turer, utkastet och delningslänken direkt, och kakan med dialognyckeln tas bort, så att en omladdning börjar tomt. Har någon redan tagit över utkastet är det den personens, och det står kvar. Då slutar bara nyckeln gälla, så att samtalet försvinner från webbläsaren. Det här är en vanlig radering av raderna, inte plattformens radering av en person: besökaren är ett anonymt delat konto, så det är dialogen som raderas, inte en person.

Det som finns kvar efteråt:

- **Händelserna.** Varje steg lämnar en händelse i loggen, och den står kvar. Ingen av start-händelserna bär något besökaren skrev, bara id, nummer, läge, status och version. Glömningen lämnar själv en händelse med dialogens id.
- **Räknarna.** Timkvot, dygnskostnad och besökarkvot påverkas inte. Besökarkvotens hash försvinner efter två dygn som vanligt.
- **Loggar.** Plattformens anropsloggar och modellvärdens loggar har sin egen lagringstid. De bär inte samtalets text.

Migreringarna kan bara byggas på i efterhand, aldrig ändras. Det här är det billiga tillfället att ändra formen.

## 8. Scenariot testet ska spela upp

**Det lyckliga flödet:**

1. En besökare öppnar en dialog. Den startar i AI-läge, och timkvoten räknas upp.
2. Besökaren svarar på fem frågor, och utkastet fylls i del för del.
3. Besökaren byter namn på ett steg, till exempel från "kontroll" till "besiktning". Det blir en ny version och en ny händelse.
4. Besökaren skapar en delningslänk. Kollegan läser utkastet via länken.
5. Besökaren loggar in och tar över utkastet. Utkastet är nu övertaget av den personen.

**Nekanden som ska bevisa skyddet:**

- Besökare B, med sin egen dialognyckel, kan inte läsa eller ändra A:s dialog eller utkast.
- Kollegan med länk kan inte ändra, svara eller ta över.
- När utkastet är övertaget visar den gamla länken ingenting längre, och besökaren kan inte dela det igen.
- När utkastet är övertaget får dialognyckeln bara veta att det är övertaget och vart det gick. Den läser varken utkastet, det ägaren skriver i det efteråt, eller samtalet. Nyckeln ligger kvar i en kaka, kanske på en delad dator.
- En annan inloggad person kan inte ta över A:s utkast, varken med eller utan delningslänken.
- Ett utkast som redan är övertaget kan inte tas över igen.
- Besökarrollen kan inte skriva assistentens sida. Nyckeln är reserverad för systemkonton, och behörighetslintningen nekar en roll som försöker ta den.
- Den 51:a dialogen inom en timme startar i **guidat** läge och får ett komplett utkast, alltså inget fel.
- När dygnstaket nås mitt i en dialog går den över till guidat läge och blir klar.
- Ingen i tenanten `acme` ser något hos Substrat.
- Ett utkast som ingen tagit över är borta efter 30 dagar.
- När besökaren glömt samtalet finns varken turer, utkast eller delningslänk kvar, nyckeln öppnar ingenting, och en ny dialog börjar tom. Besökare B:s nyckel kan inte glömma A:s samtal.
- Att glömma ett övertaget samtal tar bara bort nyckeln. Ägarens utkast står kvar.

Tester som väntar på en tidsgräns ska inte vänta på riktigt. De använder en klocka i testet.

## 9. Beslut

Ägaren godkände förslagen 2026-12-09, med ändringarna i punkt 6 och 7.

1. **Modell:** `@cf/deepseek-ai/deepseek-v4-flash-0731` på Cloudflares nätverk, som är globalt och inte EU. Den bara sluggen `deepseek/…` används aldrig. Dialogen säger ärligt: "Uppgifterna lagras i EU. Svaren skrivs av en AI-modell som körs på Cloudflares nätverk." Hemsidans kort om EU gäller själva systemen och står kvar.
2. **Kostnadstak:** 200 kr per dygn. Justeras när vi har mätt vad en dialog kostar.
3. **Personalens insyn:** bara räknarna. Samtal och utkast är inte läsbara för personal.
4. **Gräns per besökare:** 3 AI-dialoger per dygn, därefter guidat läge.
5. **Övertagande:** inloggning via dashboardens inloggning. **Steg 1:** det övertagna utkastet följer med när personen bokar ett samtal. **Steg 2**, senare och separat: "ny app från specifikation" i dashboarden.
6. **Adress, ändrad:** dialogen ligger **på hemsidan, www.substrat.net**. Hur det går till står i avsnitt 9a.
7. **Robotskydd, ändrat:** Turnstile prövas när en dialog startar. Det används om det går smidigt, och tas annars bort med en förklaring. *Senare uppskjutet, se 9b.*
8. **Inloggning lokalt:** `dev-issuer`. Den riktiga kopplingen till dashboardens inloggning görs från början.
9. **Driftsättning:** hostat hos Substrat.
10. **Skydd mellan besökare:** dialognyckeln, som i avsnitt 4.

## 9b. Beslut efter bygget (2026-12-09)

Ägaren godkände tabellerna (`0001-init`) och behörigheterna (`PERMISSIONS.md`), och beslutade:

1. **Samtalet ligger i vertikalens egen tabell**, inte i `engine-assistant`. Plattformsärendet substrat-run/substrat#4230 beskriver vad som saknas för ett konto per dialog.
2. **Ägaranspråket:** efter första driftsättningen loggar någon från Substrat in först, på förhandsadressen, innan www kopplas.
3. **Ett anrop utan känt pris nekas**, i stället för att räknas som 0 kr.
4. **Delningslänken slutar gälla när utkastet tas över.**
5. **"Boka ett samtal" är dold** tills ägaren ger en bokningsadress.
6. **Turnstile skjuts upp.** Kontrollen finns kvar men är avstängd tills en webbplatsnyckel och en hemlighet finns. De andra gränserna gäller utan den.
7. **En betald modellkörning lokalt** görs för att pröva DeepSeek mot systemprompten.

**Före varje steg utåt stannar arbetet och frågar ägaren.** Det gäller den första driftsättningen eller pushen till produktion, och ändringar av domän eller DNS för www.substrat.net. Att sammanfoga PR:en med vertikalen är också ägarens beslut.

## 9a. Adress och routing på www.substrat.net

**Ett origin för allt.** Vertikalen serverar både hemsidans sidor och dialogen:

- **Sidorna**, alltså svenska på `/` och engelska på `/en/`, är vanliga statiska filer. De byggs in i vertikalen som **inbyggda statiska filer** och serveras från Cloudflares edge **utan att vertikalens kod körs**. De är lika snabba och lika bra för sökmotorer som en statisk sajt, och de fungerar även om vertikalens kod ligger nere.
- **Dialogens API** ligger under `/api/`. Bara de anropen, och plattformens egna `/internal/`, går till vertikalens kod.
- En sida som inte finns ger en vanlig 404-sida, inte startsidan.

I paketets deklaration blir det:

```jsonc
"assets": {
  "directory": "site",
  "notFoundHandling": "404-page",
  "runWorkerFirst": ["/api/*", "/internal/*"]
}
```

**Dialognyckeln** ligger i en kaka på samma origin, med flaggorna `HttpOnly`, `Secure` och `SameSite=Lax`, och med sökvägen `/api/`. Skript på sidan kan inte läsa den, och inga tredjepartskakor behövs. Delningslänken är `/utkast/#<nyckel>` respektive `/en/draft/#<nyckel>`, och den är en annan nyckel. Efter `#` når nyckeln aldrig en server, en logg eller en Referer. Länken slutar gälla när utkastet tas över.

**Inloggning:** "Spara och bygg" skickar personen till dashboardens inloggning och tillbaka till `/api/start/ta-over`. Där tas utkastet över, och sedan landar personen på utkastet.

**Det som måste göras utåt, och som väntar på ägarens klartecken:**

1. I dag serverar både `substrat.net` och `www.substrat.net` dokumentationssajten från samma Pages-projekt. `www` behöver tas bort som domän i Pages-projektet och kopplas till vertikalen (`substrat hostnames bind … --domain www.substrat.net`, med DNS-validering).
2. **Ett beslut som följer av det:** vad `substrat.net` utan www ska vara. Mitt förslag är att dokumentationen flyttar till `docs.substrat.net` och att `substrat.net` pekar vidare till `www`. Det är en egen ändring med egna länkar att flytta, och den görs inte i det här arbetet.

## 10. Utanför ramen

Det här bygger vi medvetet inte nu:

- **Hemsidans sidor som innehåll.** De är statiska filer som vertikalen serverar, och de har ingen egen logik. Kundcase och citat redigeras som filer.
- **Kontoskapande.** Det sker i dashboarden.
- **Själva bygget av systemet.** Det sker i studion.
- **Betalning.**
- **Överlämning till en människa i chatten.**
- **Minne mellan dialoger.**
- **Röst.**
- **Statistik** utöver räknarna i avsnitt 5.
- **Andra språk** än svenska och engelska.

---

## Granskningsfrågor (besvarade i v0.2)

1. **Skyddet mellan besökare:** dialognyckeln godkänd.
2. **AI:n körs inte i EU:** godkänt, med den ärliga texten i dialogen.
3. **Personalens insyn:** bara räknarna.

---

## Roller och behörigheter (genererat)

<!-- substrat:roles -->

| Role | What they can do |
| --- | --- |
| `besokare` | `dialog:glomma` — Forget a dialog for good, given its dialog key: its turns, its draft and its share link are deleted. A claimed draft stays its owner’s; only the key stops working<br>`dialog:starta` — Start a dialog on the homepage<br>`dialog:svara` — Answer in a dialog and read it, given its dialog key<br>`utkast:dela` — Make a read-only share link to a dialog's draft, given its dialog key<br>`utkast:redigera` — Change a dialog's draft, given its dialog key |
| `lanklasare` | `utkast:las-delat` — Read a draft, given its share key. Nothing else |
| `start-personal` | `start:raknare` — See the counters: dialogs per day and mode, model cost per day, claimed drafts. Never a conversation or a draft |
| `utkastagare` | `utkast:ta-over` — Claim the draft of a dialog you hold the key to |

Held by a platform host, never given to a person:

| Role | What it can do |
| --- | --- |
| `assistent` | `dialog:assistera` — Write the assistant's side of a dialog and fill in its draft, inside a turn the visitor opened. For the assistant's system principal only |

Shared one record at a time, without a role:

| Record | What the person it is shared with can do |
| --- | --- |
| `utkast` | `utkast:andra` — Change a draft you have claimed<br>`utkast:las` — Read a draft you have claimed |

<!-- /substrat:roles -->

## Datamodell (genererat)

<!-- substrat:entities -->

```mermaid
erDiagram
    e1["dialog"] {
        string guidat_skal
        string id PK
        string lage
        string nyckel_hash
        string sprak
        string startad
        string status
        number turer
    }
    e2["tur"] {
        string dialog_id PK
        number seq PK
        string sida
        string skapad
        string text
    }
    e3["utkast"] {
        string arbetssatt
        string dela_hash
        string dialog_id
        string gar_ut
        string id PK
        string kopplingar
        string nasta_ar
        string overtagen_at
        string overtagen_av
        string regler
        string roller
        string skiss
        string titel
        string uppdaterad
        number version
    }
```

<!-- /substrat:entities -->

## Processer (genererat)

<!-- substrat:processes -->

_No lifecycle is declared: nothing here moves through stages._

<!-- /substrat:processes -->

## Decisions log

- 2026-12-09: `0001-init` (sju tabeller) och `PERMISSIONS.md` godkända av ägaren. De tre avsnitten ovan genereras av `substrat concept sync` från `model.json` och `PERMISSIONS.md`, och `pnpm lint:concept` fallerar när de inte stämmer. En rad läggs till här, för hand, vid varje ändring av modellen eller en behörighet.
- 2026-12-10: Vertikalen flyttade in i Substrats repo som `demos/start`. Modulens id blev paketnamnet `@substrat-run/demo-start` och rättighetsnyckeln `start`; tabeller och nycklar är oförändrade.
- 2026-12-10: Ny operation `start/rakna-anrop` under den redan systemreserverade nyckeln `dialog:assistera`: ett modellanrop som fått ett pris men inget användbart svar räknas mot dygnstaket innan dialogen går guidad. Ingen nyckel eller roll ändrades.
- 2026-12-10: `start/dialog` svarar för ett övertaget utkast bara med att det är övertaget och dess id, så dialognyckeln läser varken utkastet eller samtalet efter övertagandet.
- 2026-12-10: Ny nyckel `dialog:glomma` hos rollen `besokare`, för den nya operationen `start/glom` (besökaren glömmer sitt samtal; ägarens önskemål 2026-12-10, se avsnitt 7). Ingen migrering: inga tabeller eller kolumner ändrades.
- 2026-12-11: `start/utga` körs när något har gått ut i stället för varje timme (`due: 'event'`): en ny dialog skriver när dess utkast och dess dygnsräkning går ut, och varje körning skriver nästa tid. Schemat håller samma nyckel som förut, ingen roll ändrades och ingen migrering behövdes. Timtakten gäller kvar där värden saknar scopets alarm.
- 2026-12-19: Varje modellanrop rapporteras till plattformen med modellvärdens egen rad, i samma transaktion som svaret eller räkningen. Tre operationer under `dialog:assistera` tar emot raden som ett frivilligt fält: `start/assistent-svar`, `start/rakna-anrop` och `start/ga-over-till-guidat`. Ingen nyckel eller roll ändrades, och ingen migrering behövdes. Tidigare anrop rapporteras inte i efterhand.
