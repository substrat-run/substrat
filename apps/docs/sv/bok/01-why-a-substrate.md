# 1. Varför ett substrat alls

All affärsprogramvara för en viss bransch – en app för fälttjänst, ett verkstadssystem,
en kliniks bokningsverktyg – är till största delen samma programvara. Inte i den del som
någon betalar för, alltså orden, skärmarna och priserna. Utan i delen under den:
tenanter, roller, behörighetskontroller, en granskningslogg, migreringar, driftsättningar,
säkerhetskopior, ett flöde för inbjudningar och ett sätt att köra en kopia av produktionen
utan att röra produktionen.

Den underliggande delen är kanske 80 % av koden och nästan hela risken. Det är också den
del som är fel i nästan varje sådant system, på samma få sätt, och sätten är inte
subtila:

- **Ett `WHERE tenant_id = ?` som saknas.** Ett enda glömt villkor, och en fråga läser
  en annan kunds rader. Typkontrollen ser det inte, testerna har inte två tenanter i
  sig, och felet är tyst tills det är en dataläcka.
- **En behörighetskontroll som aldrig skrevs.** Hanteraren som listar är skyddad, men
  inte hanteraren som exporterar, för den lades till i all hast ett halvår senare.
- **En granskningslogg som är ett `log.info`-anrop.** Den är komplett exakt så länge
  alla kommer ihåg att skriva en rad, vilket betyder att den inte är komplett.
- **Tillståndsmaskiner som hålls av konvention.** En rad går från `draft` till
  `invoiced` för att varje kodväg råkar flytta den så – tills en inte gör det.

Alla fyra är exempel på samma sak: en invariant som systemet *är beroende av*, upprätthållen
av att en människa kommer ihåg. Botemedlet är inte bättre disciplin. Det är att flytta
invarianten till en plats där disciplin inte behövs.

## Satsningen

Substrat satsar på att det här substratet är värt att bygga en gång, ordentligt, och att
"ordentligt" betyder att **körmiljön vägrar**, inte att dokumentationen avråder.

Därför äger en kärna tenanter, behörigheter, händelser, migreringar och
transaktionsgränsen, och den äger dem på ett sätt som modulkoden inte kan välja bort. Det
finns inget `WHERE tenant_id` att glömma, för en hanterares `ctx.sql` är redan inne i en
enda tenants databas och har ingen syntax för att nå en annan. Det finns ingen ändring
utan granskningsspår, för händelsen skrivs i samma transaktion som raden, och kuvertet
stämplas av kärnan, inte av den som anropar. Det finns ingen okontrollerad operation, för
en kontroll som aldrig anropades lämnar ett eget spår.

Det är påståendet som [Why runtime enforcement?](/guide/why-substrat) (på engelska)
argumenterar utförligt för. Den här boken tar det för givet och visar maskineriet.

## De tre skikten

<LayerStack />

Läs bilden nerifrån och upp.

**Kärnan** äger det som aldrig får bli fel. Den tillhandahåller ett `OperationContext` –
`sql`, `emit`, `check`, `link`, `grant`, `now` – och inget annat. Den känner inte till några
domänentiteter alls: den har aldrig hört talas om en arbetsorder eller en faktura, och går
inte att få att göra ett undantag för någon av dem.

**Publicerade moduler** äger invarianterna inom en domän. Arbetsordermodulen vet att en
slutförd order inte kan gå tillbaka till schemalagd, att varje tillståndsändring skickar
en händelse och att ett exporterat faktureringsunderlag inte kan ändras efteråt. Det finns
nio i kodförrådet, alla utan gränssnitt: inga skärmar, inga egna ord, inga åsikter om vad
du kallar saker. Koden och paketnamnen kallar dem fortfarande *engines*.

**Appar** äger allt som en användare rör vid: orden, rollerna, priserna, skärmarna och
arbetsflödet. En app sätter samman publicerade moduler på samma sätt som ett program sätter
samman bibliotek, med skillnaden att bibliotekets invarianter upprätthålls underifrån i
stället för att man litar på dem.

Gränsen mellan de två nedre banden och det översta är den intressanta, och den är dragen
där den är med avsikt. Under den går förändring långsamt, granskas och versioneras,
eftersom fel där kostar mycket. Över den går förändring fort – en app är precis den sortens
kod som en AI-agent eller ett litet team kan skriva snabbt, eftersom de dyra misstagen inte
går att göra. Du kan inte hoppa över ett tillstånd. Du kan inte glömma en kontroll utan att
något märker det. Du kan inte läsa en annan tenants data.

Det är den egentliga produkten: inte "AI skriver din app", utan *en plats där det inte är
vårdslöst att låta AI skriva din app*. [Where AI mistakes stop](/guide/ai-guardrails)
(på engelska) för det resonemanget och namnger de konkreta felen.

## Vad det kostar dig

Det är värt att vara rak om bytet, för det är ett verkligt byte.

**Du ger upp godtycklig dataåtkomst.** En hanterare läser och skriver genom `ctx.sql`,
inom ett scope, och inget annat. Ingen anslutningspool, ingen andra databas, ingen `fetch`
till en närliggande tjänst. Om din design kräver att en hanterare läser över flera tenanter
måste designen ändras; körmiljön ger inte efter.

**Du ger upp join över moduler.** En annan moduls tabeller är privata – inte "var snäll
och låt bli", utan en gräns som lintas och granskas. En app som vill ha extra fält på en
publicerad moduls entitet håller en egen sidotabell, med den modulens id som nyckel, och
lägger aldrig till en kolumn uppströms.

**Du ger upp att allt sker synkront.** Effekter som inte stannar i scopet – att skicka
e-post, anropa en leverantör, skriva tillstånd i katalogen som gäller hela tenanten – sker
inte direkt inne i din transaktion. De begärs, och utförs vid sidan av. Kapitel 5 handlar
till stor del om det.

I utbyte blir en hel klass av fel omöjlig i själva strukturen, inte bara ovanlig, och du
får den driftmässiga halvan – granskning, ögonblicksbilder, förhandsversioner, migreringar,
återställning – som egenskaper hos substratet i stället för som projekt.

## Vad som inte ingår

Substrat är inte en BaaS, inte en ORM och inte ett lågkodsverktyg. Det genererar inte dina
skärmar. Det genererar din API-klient och publicerar några valfria webbkomponenter för de
delar av en affärsapps skärmar som är svåra och likadana överallt (kapitel 9). Det har
åsikter om tenanter men inga om vilket ramverk som ritar dina skärmar.

Det är inte heller färdigt. [What Substrat doesn't have (yet)](/guide/what-substrat-lacks)
(på engelska) är den aktuella listan, och boken pekar ut de luckor som spelar roll där de
dyker upp i stället för att spara dem till slutet.

## Orden som boken använder

En handfull begrepp bär det mesta härifrån. Vart och ett får sitt eget kapitel senare, men
inget av dem bör användas innan det är definierat, så här står de på ett ställe.
[Ordlistan](/sv/bok/ordlista) visar dessutom vilket engelskt ord som hör till varje svenskt.

Modellen har **fem begrepp: scope, modul, app, lager och beroende**. Varje regel i boken
hör till ett av dem, eller till en egenskap som ett av dem har.

**Scope.** Enheten för data, isolering och behörighet: en databas som kör en transaktion i
taget och som hör till en tenant och en app, till exempel en filial, en klient eller en
fastighet (kapitel 2). Ett scope har en deklarerad **typ** och kan ha ett överordnat scope.
Varje app har ett **hemscope** per tenant, som håller det som gäller hela tenanten inom den
appen.

**Modul.** Den enda sortens kod som någon skriver, och den enhet som kärnan laddar in i ett
scope. En modul är en registrering: ett **manifest** (dess id, behörighetsnycklarna den
deklarerar, händelserna den skickar och tar emot, dess schemaläggningar och jobb), plus dess
SQL-migreringar, dess operationshanterare, deras indatascheman och dess
händelsekonsumenter. En **publicerad modul** är en modul som publiceras för återanvändning,
till exempel arbetsordrar, fakturering eller bokning: den äger invarianterna i en domän och
har inga skärmar och inga egna ord. En **koppling** är en modul med en nätverksdel, som körs
utanför scopet.

**App.** Det som driftsätts: en uppsättning moduler i fasta versioner. En app äger allt som en
användare rör vid i en bransch: orden, rollerna, priserna, skärmarna och arbetsflödet. Den
registrerar en egen modul bredvid de publicerade moduler den sätter samman, i en fast
ordning, eftersom den ordningen också är den ordning som migreringarna körs i. Runt
modulerna levererar den en **worker**: HTTP-rutterna, inloggningsdörren och skärmarna.
Gränsen som spelar roll går mellan kod som delar ett scope och appar som äger var sitt, och
kapitel 8 drar den.

**Lager.** Data som hör till ett scope och ligger i ett objekt som plattformen driver, till
exempel en graf, filer eller ett sökindex. Det nås genom en bindning som appen deklarerar,
och har en **drivrutin** som plattformen registrerar. Det är inte en del av scopets egen
databas (kapitel 2).

**Beroende.** Kanten mellan två appar. I dag skriver en app det som flera deklarationer:
anropen den gör, händelserna den importerar och appen den tar sina personer från (kapitel 8).

**Äldre namn.** Koden skrevs innan de här orden bestämdes, och behåller sina egna. En
`vertical` i ett paketnamn, ett manifestfält eller en katalog är en app, och en `engine` är
en publicerad modul. Ingenting i koden byter namn, så du kommer att möta båda, och boken
använder kodens ord där den citerar kod.

Orden som stöder de fem:

**Tenant.** Företaget som betalar. Det är gränsen för fakturering och identitet.

**Miljö.** Där en app körs inom en tenant. Produktion finns alltid; en ägare kan lägga till
namngivna miljöer bredvid den som serverar en annan version (kapitel 10).

**Huvudversion.** Versionsgränsen inom vilken en app bara ändras genom tillägg. En ändring
som bryter något är en ny huvudversion, som serveras bredvid den gamla (kapitel 10).

**Operation.** En namngiven, behörighetskontrollerad ingång till en modul som körs i en
transaktion. Den anropas som `module/name`, till exempel `workorder/create`. Det är det
enda sättet som något ändrar ett scopes data.

**Dörr.** Den del av en apps worker som loggar in en person och kopplar deras inloggning
till en principal i scopet, innan någon operation körs: `workerDoor` (kapitel 3). Där läggs
en person till vid första besöket, där släpps en inbjuden person in, och där frågar ett
plugin en annan app vem någon är.

**Kringkod.** Kod i appens worker som *inte* är modulkod: servern, startdatan, rutterna,
testerna. Reglerna i kapitel 4 binder modulkod, och det är i kringkoden som det undantagna
arbetet sker, till exempel att anropa en språkmodell.

**Ryggraden.** Kärnans egna tabeller, som alla heter `_substrat_*`, i varje scope och i
katalogen: händelsernas utkorg, leveransjournalen, loggen över nekade anrop,
behörighetstuplerna, kön av plattformsuppdrag och administratörsloggen. Modulkod får läsa
ryggraden men aldrig skriva i den. Det är den post som resten av systemet litar på.

**Händelse.** Ett faktum, stämplat av kärnan, om att en ändring skett. Den skrivs till
**utkorgen** i samma transaktion som ändringen (kapitel 5).

**Konsument.** En moduls hanterare för en annan moduls händelse. Den körs i samma scope, i
en egen transaktion, som en systemaktör.

**Utförare.** En hanterare som *värden* registrerar för en händelse, och som körs utanför
scopet med plattformens befogenheter, för effekter som ett enskilt scope inte kan åstadkomma.
En kopplings nätverksdel är den utförare du oftast möter: plattformen ger den en anslutning
per anrop, med nycklarna och behörigheten att anropa exakt en extern leverantör.

**Plattformsuppdrag.** En begäran, som en operation skriver in i ryggraden, om att
plattformen ska göra något privilegierat åt scopet, till exempel skapa ett annat scope.
Plattformen utför det senare och skriver tillbaka resultatet.

**Leveransmäklare.** Ett objekt per tenant och app som ett scope lämnar över det som det
har committat till, och som därifrån äger leveransen, med nya försök, pauser och obeställbara
händelser (kapitel 5). Det är byggt men avstängt som standard, så i dag gäller den tömning
som kapitlet också beskriver.

**Jobb.** Arbete som en modul deklarerar och en operation startar, och som körs i omgångar
utanför alla anrop. Ett jobb kan lägga sina omgångar i en container som plattformen
tillhandahåller (kapitel 4).

**Kontrollplan, katalog.** Plattformens egen tjänst och databasen den håller: vilka
tenanter och scopes som finns, vart de routas, vem som har vilken roll, och
administratörsloggen.

**Peer.** En annan app i samma tenant, som anropar med en appidentitet under behörigheter
som den mottagande appen deklarerar. Dess scope är fortfarande en separat transaktion
(kapitel 8).

**Export, import, läsposition.** En producent deklarerar vilka händelsetyper som får lämna
dess scope. En konsument deklarerar vilka den tar emot från den producenten och sparar sin
position i strömmen som en läsposition i sin egen databas (kapitel 8).

**Fullmaktslänk.** En hemlighet som bär avgränsad behörighet över ett delträd av entiteter,
och som kontrolleras vid varje användning. Den är något annat än en tilldelning till en
namngiven person (kapitel 6).

**Plugin.** En app som inte äger några egna personer, med ett beroende på sin värdapp. Den
loggar in personer hos samma utfärdare som en annan app i tenanten och frågar den appen vem
varje inloggning är (kapitel 8).

**Delegerat anrop.** En app som anropar en annan *som den inloggade personen*, med en token
som utfärdaren bytt till åt dem. Det som den mottagande appen deklarerar att den får
delegera är ett tak för varje kontroll (kapitel 8).

**Anrops-id.** Det id som ett anrop bär genom hela sin app: i svarets header, på varje
händelse och loggrad som det orsakade där, och på varje utgående anrop som det gjorde
(kapitel 12). Ett peer-anrop in i en annan app är ett eget anrop där, med ett eget id, och
anger anroparens id som sin förälder.

## Två bilder, ett system

Det finns två sätt att se på det som följer, och du behöver båda.

Skiktbilden ovan visar *vad koden är*: vilket paket som äger vilket ansvar, och åt vilket
håll beroendena pekar. Det är bilden du behöver när du avgör var en ändring hör hemma.

Den andra bilden visar *hur det körs*: ett anrop som kommer till ett värdnamn, löses upp
till en tenant och ett scope och når en databas som håller det scopets data och ingen
annans. Det är nästa kapitel, och det är det som gör resten av boken begriplig.

---

**Nästa:** [Tenanter, scopes och en databas var →](/sv/bok/02-tenants-and-scopes)
