---
description: "Boken om hur Substrat hänger ihop, på svenska: vägen för ett anrop, en händelses liv och de två klockorna. Kapitlen översätts ett i taget från den engelska upplagan."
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

::: info Målarkitekturen
Boken beskriver plattformen som den körs i dag. Tre saker som den går igenom håller på att
ersättas: den delade hemligheten mellan routern och en app, kontrollplanet som den del som
tömmer varje scope, och genomgången som körs var femtonde minut. Kapitlen säger det där de
beskriver dem. [Where the platform is going](https://github.com/substrat-run/substrat/blob/main/docs/target-architecture.md)
(på engelska) visar del för del vad som är beslutat och vad som är byggt.
:::

## Om den här översättningen

Den svenska upplagan översätts kapitel för kapitel från den engelska. Tills ett kapitel
finns här läser du det i [den engelska upplagan](/book/). Språkvalet högst upp på varje
kapitelsida tar dig till samma kapitel på det andra språket, när det finns där.

Kod står kvar på engelska: identifierare, behörighetsnycklar, kommandon, API-namn och
filsökvägar ser ut precis som i koden, så att du kan söka efter dem. Hur varje begrepp
heter på svenska står i [ordlistan](/sv/bok/ordlista).

## Ett ord om ärlighet

Substrat är 0.x. Flera saker i boken beskrivs som byggda eftersom de är det, och några
beskrivs som inte byggda eftersom de inte är det. Har en mekanism en känd lucka säger
kapitlet det just där du annars skulle anta att den var täckt, inte i en fotnot.
[What Substrat doesn't have (yet)](/guide/what-substrat-lacks) (på engelska) samlar allt
det på ett ställe.
