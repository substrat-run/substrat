---
description: "Boken om hur Substrat hänger ihop, på svenska: femton kapitel från vägen för ett anrop till drift, översatta från den fjärde engelska upplagan."
---

# Substrat från början till slut

Det här är boken. Resten av dokumentationen är en referens: du kommer med en fråga, hittar
sidan som svarar och går vidare. Det fungerar bra när du redan känner systemets form, och
dåligt innan dess. Ingenting i en referens berättar hur delarna *hänger ihop*: vad som
anropar vad, vad som händer från att ett anrop kommer in till att en rad skrivs, och vem som
gör om vad när något går fel.

Därför är den här delen något annat. Femton kapitel som ska läsas i ordning, från pärm till
pärm, på en lång eftermiddag. Boken förutsätter bara att du har skrivit serverkod förut. Den
upprepar lite: där en referenssida redan säger något bra länkar boken dit och går vidare.

**[Ladda ner som e-bok](/sv/bok.epub)** (EPUB, för Apple Books, Kobo och andra läsplattor),
eller läs den här, kapitel för kapitel.

## Det här vet du när du är klar

::: info Målarkitekturen
Boken beskriver plattformen som den körs i dag. Fyra saker som den går igenom håller på att
ersättas: den delade hemligheten mellan routern och en app, kontrollplanet som den del som tömmer
varje scope, genomgången som körs var femtonde minut, och det enda katalogobjekt som håller varje
tenants rader. Mycket av det som ersätter dem är byggt och avslaget, och kapitlen säger vilket, där
de beskriver dem.
[Where the platform is going](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md)
(på engelska) visar del för del vad som är beslutat och vad som är byggt.
:::

- Vad orden betyder: de fem begreppen, scope, modul, app, lager och beroende, och orden runt
  dem: tenant, dörr, plugin, ryggraden, konsument, utförare, koppling, plattformsuppdrag, jobb,
  leveransmäklare, anrops-id.
- Vad ett scope är, varför vart och ett är sin egen databas, och vad det ger.
- Hela vägen för ett HTTP-anrop, från värdnamn till SQL och tillbaka, med varje hopp namngivet,
  inklusive dörren som avgör vem en inloggad person är i den här appen.
- Vad en hanterare kan nå, vad den inte kan, och varför varje förbud finns. Också varför ren SQL
  utan frågebyggare är tillräckligt säker, varför tidsstämplar är text, och vad en långsam `await`
  blockerar. Och vart arbete som är för tungt för en worker tar vägen: ett jobb, kört i en
  container som plattformen tillhandahåller.
- Hur en händelse kommer från `ctx.emit` till en konsument i en annan modul, vad som händer när
  konsumenten kastar, och vilka fel som försöks igen och vilka som inte gör det. Också hur ett
  plattformsuppdrag körs på några sekunder i stället för vid nästa svep, och leveransmäklaren som
  ska äga varje meddelande efter commit.
- Hur behörighetskontroller besvaras utan ett nätverksanrop.
- Varför publicerade moduler aldrig anropar varandra, och vad de gör i stället.
- Hur aviseringar gör ett tillfälle till varaktig e-post eller en daglig sammanfattning, och hur
  assistentmodulen skiljer konversationshistorik, en körande modell och godkännandet av en
  ändring från varandra.
- Var gränsen mellan en modul och en annan app går, och vad som passerar den: peer-anrop och
  exporterade händelser, ett plugin som hämtar sina personer från en annan app, ett anrop som görs
  som den inloggade personen, och en app som skapar tenanter.
- Vad plattformen tillhandahåller för skärmar, och vad den med avsikt inte gör.
- Vad `substrat push` faktiskt gör, vem som bygger utgåvan, och vad som händer med data över ett
  versionsbyte, inklusive en migrering som skulle förlora dem. Vad en brytande ändring i en app som
  andra tenanter installerar blir, och vad en miljö bredvid produktionen är.
- Vilka de två bakgrundsklockorna är, vad var och en sveper, och varför båda är larm snarare än
  cron-jobb.
- Vad plattformen registrerar om en app som körs, från stickprov på trafik till exakt
  händelsehistorik, hur ett anrops-id kopplar ihop ett svar, dess loggrader, dess händelser och
  posterna det rörde, och hur ett spår-id följer det över appar.
- Vilken logg som är granskningsloggen för vilken fråga, hur händelser lämnar sitt scope för en sjö
  som du kan fråga med SQL, och vad en app har om en person.
- Hur en app mäter och fakturerar sina egna kunder, hur plattformen mäter en tenant och prissätter
  vad den kostar, och vad som inte räknas än.
- Vad som går sönder i produktion, var du tittar, och vad livscykeltillstånden betyder.

## Så läser du den

Rakt igenom. Varje kapitel slutar där nästa börjar, och senare kapitel lutar sig mot tidigare –
kapitel 5 förutsätter kapitel 4:s bild av en hanterare, kapitel 11 förutsätter kapitel 5:s utkorg,
kapitel 8 lutar sig mot kapitel 3 och 6, och kapitel 12 till 14 förutsätter kapitel 4 och 5. Om ett
ord får dig att stanna finns begreppen i slutet av kapitel 1, och hur varje ord heter på svenska
står i [ordlistan](/sv/bok/ordlista). Länken **Nästa** längst ned på varje sida är den tänkta vägen.

Två kapitel är värda att läsa även i fel ordning, eftersom de är de som referensen verkligen inte
täcker någonstans: [En händelses liv](/sv/bok/05-one-event) och
[De två klockorna](/sv/bok/11-the-two-clocks).

## Läs den i en fil

Den svenska boken finns också som en enda fil:

- **[bok.epub](/sv/bok.epub)** – en riktig EPUB 3, med omslag och innehållsförteckning. Länken
  laddar ned filen; öppna den därifrån i Apple Books, Kobo eller något annat som läser EPUB, så
  kommer den ihåg var du var och låter dig ställa in typsnittet som du vill ha det. På en telefon
  är det ett steg mer än att trycka på en länk – se nedan.

Den genereras från de här kapitlen när sajten byggs, så den kan inte hamna efter. Den engelska
upplagan finns dessutom som ren text, [book.txt](/book.txt), och som en enda utskrivbar
webbsida, <a href="/book/read.html" target="_self">book/read.html</a>. De två finns bara på
engelska.

::: tip Läsa den på en telefon
Det finns ingen URL som öppnar Böcker direkt – iOS avgör det utifrån själva filen. Att trycka på
**bok.epub** i Safari laddar ned den; när du öppnar den från Filer erbjuds Böcker, som
synkroniserar den till dina andra enheter. På en Mac gör ett dubbelklick på nedladdningen samma
sak i ett steg.
:::

Om du vill ha *referensen* i en fil i stället – varje sida på den här sajten, inte bara boken – så
är det [llms-full.txt](/llms-full.txt), och registret som agenter läser först är
[llms.txt](/llms.txt). Båda är på engelska.

## Om den här översättningen

Den svenska upplagan är översatt från den fjärde engelska upplagan, 7 december 2026, och har alla
femton kapitel. Språkvalet högst upp på varje kapitelsida tar dig till samma kapitel på det andra
språket.

Kod står kvar på engelska: identifierare, behörighetsnycklar, kommandon, API-namn och
filsökvägar ser ut precis som i koden, så att du kan söka efter dem. Samma sak gäller
kodkommentarer, diagram och dashboardens etiketter, som är engelska i produkten. Sidor som boken
länkar till och som bara finns på engelska är märkta så. Hur varje begrepp heter på svenska står
i [ordlistan](/sv/bok/ordlista).

## Det här är nytt i den här upplagan

**Fjärde upplagan, 7 december 2026.** Den här upplagan går igenom de tre hela veckorna
[16–22 november](/changelog/2026-w47), [23–29 november](/changelog/2026-w48) och
[30 november–6 december](/changelog/2026-w49) (på engelska), och det som mergades den 7 december.
Inget kapitel är nytt och inget har flyttats, så varje adress från den tredje upplagan fungerar
fortfarande.

**Orden har ändrats.** Plattformen beskriver sig nu med fem begrepp: scope, modul, app, lager och
beroende. Det som tidigare upplagor kallade en *vertical* är en **app**, en *engine* är en
**publicerad modul**, ett lagers *kind* är dess **drivrutin**, och en *first-party*-koppling är en
**plattformskoppling**. Boken använder de nya orden genomgående, och begreppen i slutet av
kapitel 1 är omskrivna kring dem. Koden, paketnamnen och sidadresserna behåller de gamla orden, så
kapitel 7:s adress säger fortfarande `engines-and-verticals`. Frågan som den tredje upplagan
lämnade öppen, om en modul och en *vertical* behöver två ord, besvaras av den ändringen.

| Om du läste den förra upplagan | Dit du ska gå tillbaka |
|---|---|
| De fem begreppen och de omskrivna begreppsförklaringarna | [Kapitel 1](/sv/bok/01-why-a-substrate) |
| Scopetyper, ett föräldrascope och hemscopet; ett lageranrops bevis; inget lager delat mellan appar | [Kapitel 2](/sv/bok/02-tenants-and-scopes) |
| Routerns rutter lästa från kanten, med en livscykel levererad till driftsättningen; geohuvuden och `traceparent`; den genererade worker-ingången och egen registrering | [Kapitel 3](/sv/bok/03-one-request) |
| Jobb, containerpass och deras enda publika läsning, och processer; `ctx.storeProof` och `ctx.personProfile` | [Kapitel 4](/sv/bok/04-inside-an-operation) |
| Ett anropskontrakt för varje koppling; anslutningar nycklade på kontot; gränser för inkommande e-post; leveransmäklaren, byggd och avslagen som standard; `asyncapi.json` | [Kapitel 5](/sv/bok/05-one-event) |
| Roller per scopetyp; uppdelningen av katalogen, bakom brytare | [Kapitel 6](/sv/bok/06-permissions-and-identity) |
| De nya orden för *engines* och *verticals*; ett godkänt assistentanrop som en process; moduler som tar kärnan som en peer | [Kapitel 7](/sv/bok/07-engines-and-verticals) |
| Beroenden; ett köat peer-anrops tre utfall; personkontraktets profil och radering; kontrakt som andra publicerar, som en design | [Kapitel 8](/sv/bok/08-apps-made-of-apps) |
| Miljöer bredvid produktionen; en brytande ändring som en ny huvudversion; förhandsversioner på begäran och mindre forkar; ett lyfts avstämning när scopet vaknar; byggen som nekas när en genererad fil skiljer sig | [Kapitel 10](/sv/bok/10-one-deploy) |
| Arbete som förfaller genom en händelse från scopets eget larm; genomgången som blir en kontroll, och vilka delar av det som är avslagna | [Kapitel 11](/sv/bok/11-the-two-clocks) |
| Ett spår över varje hopp och *Follow its trace*; spårfrekvens per app | [Kapitel 12](/sv/bok/12-seeing-what-happened) |
| Registrerades tillgång; radering som når beroende appar och mäklarens meddelanden; katalogens loggar i sjön | [Kapitel 13](/sv/bok/13-audit-and-the-lake) |
| Den dagliga kostnadssammanställningen, påslagsschemat, det andra kontot för modellanrop, priser på sidan Billing | [Kapitel 14](/sv/bok/14-metering-and-billing) |

Kapitel 9 får händelsekontraktet på `/api/docs` och en rad om ord på ditt eget språk, och
kapitel 15 lägger till symtom för de nya formerna av fel och uppdaterar det som inte är löst.

## Ett ord om ärlighet

Substrat är 0.x. Flera saker i boken beskrivs som byggda eftersom de är det, och några
beskrivs som inte byggda eftersom de inte är det. Har en mekanism en känd lucka säger
kapitlet det just där du annars skulle anta att den var täckt, inte i en fotnot.
[What Substrat doesn't have (yet)](/guide/what-substrat-lacks) (på engelska) samlar allt
det på ett ställe.
