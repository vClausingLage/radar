# Instruction-Video-Skripte

Drei kurze Videos (je ca. 1½–3 Minuten). Jedes Skript hat eine Tabelle mit
**Bild / Aktion** (was man im Spiel tut), **Taste** und **Sprechertext /
Einblendung**. Die Sprechertexte sind Vorschläge, du kannst sie kürzen. Sie
erklären immer auch *warum* das Radar so reagiert, nicht nur, welche Taste man
drückt.

## Aufnahme-Vorbereitung (für alle drei)

- **Aus dem Build aufnehmen, nicht aus `pnpm dev`.** Im DEV-Modus zeichnet
  Matter die Kollisionsumrisse (`src/main.ts`), und über jedem KI-Schiff steht
  das Debug-Label (`AI 3 A STATIC [PATROL] …`). `pnpm build && pnpm preview`
  oder die deployte Seite zeigen das saubere Bild.
- Im Build fliegen Kreuzer immer mit der **gescripteten Doktrin**. Jev
  (`CRUISER_BRAIN: 'jev'`) gibt es nur im DEV-Server. Für One vs Two heißt das,
  dass der Kampf jedes Mal nach denselben Regeln läuft. Nur die Persönlichkeit
  (aggressiv/defensiv) wird pro Schiff ausgewürfelt.
- Das Briefing bleibt 25 s stehen. Entweder lässt du es im ersten Shot stehen
  (es erklärt die Aufgabe) oder du wartest, bis es ausblendet. Mit **B** holst
  du es wieder.
- Du nimmst am besten jedes Video in mehreren Takes auf und schneidest sie
  zusammen. Ein Raketenflug dauert einige Sekunden, die man im Schnitt raffen kann.

---

## Video 1: Duel. Track, Lock, VIM-177

**Ziel:** Der Zuschauer versteht die Kette *Suchen → Track → Lock → Schuss → Lock halten*
und warum die VIM-177 ohne Lock blind ist.

**Setup:** Menü → `Duel — one idle ship to engage` → START GAME.
Die Drohne steht ca. 675 px nördlich-nordwestlich, also knapp innerhalb des
700-px-Rings. Sie ist eine **Zieldrohne ohne Gehirn**: kein Chaff, kein Jammer,
kein Lock, keine Schüsse. Ihr Radar sucht trotzdem weiter, deshalb zeigt dein
RWR einen grünen Emitter.

| # | Zeit | Bild / Aktion | Taste | Sprechertext / Einblendung |
|---|------|---------------|-------|-----------------------------|
| 1 | 0:00 | Titelkarte über dem Startbild | – | **„Duel: Track, Lock und die VIM-177“** |
| 2 | 0:05 | Ship steht still, der grüne Kegel ist sichtbar. Langsam auf den Kegel zoomen | Zoom +/− | „Das ist mein Radar. Es sieht nicht rundherum, sondern nur in diesem Kegel. Der Strahl schwenkt darin hin und her. Ein Ziel wird nur aktualisiert, wenn der Strahl darüberstreicht.“ |
| 3 | 0:15 | Unten links auf das RWR zeigen: grüne Raute auf der Peilung der Drohne | – | „Unten links ist der Radarwarner. Die grüne Raute heißt: Da drüben sucht ein fremdes Radar und trifft mich. Er hört den Puls nur einmal, auf dem Hinweg. Das reicht viel weiter als das Echo, das mein eigenes Radar zurückbekommt.“ |
| 4 | 0:25 | Mit **R** sicher in RWS. Die Drohne liegt leicht links vor der Nase. Leicht nach links drehen, bis sie mittig im Kegel ist | R, A | „RWS ist die breite Suche, 60 Grad. Ich drehe die Nase, bis das Ziel mitten im Kegel liegt.“ |
| 5 | 0:35 | Der Track-Kasten erscheint, zuerst unruhig, dann stabil mit Geschwindigkeitsstrich | – | „Nach ein paar Durchläufen wird aus einzelnen Echos ein **Track**. Der Kasten zappelt anfangs, weil jedes Echo Rauschen enthält. Mit jedem Scan wird die Schätzung besser. Auf einen frischen Track schießt man nicht.“ |
| 6 | 0:50 | Track ist stabil. **E** drücken, der Kasten wird rot | E | „Mit E geht das Radar in **STT**, Single Target Track. Die ganze Energie geht jetzt auf dieses eine Ziel. Der Strahl sucht nicht mehr, er bleibt drauf. Das Ziel hört das übrigens: Sein Warner zeigt jetzt rot, *Lock*.“ |
| 7 | 1:00 | Kegel-Anzeige rechts: Waffe `VIM-177` und Anzahl. Falls nötig mit **Q** wählen | Q | „Am Kegelrand steht die aktive Waffe: VIM-177, semi-aktiv radargelenkt.“ |
| 8 | 1:08 | **Space**. Die Rakete fliegt gerade vom Pylon und schwenkt dann auf Abfangkurs | Space | „Fox One. Die VIM-177 hat **keinen eigenen Sender**. Sie lauscht auf das Echo, das *mein* Lock-Strahl am Ziel erzeugt, und steuert darauf zu.“ |
| 9 | 1:15 | Während des Flugs die Nase leicht auf dem Ziel halten (A/D korrigieren). Einblendung: **„Lock halten!“** | A / D | „Deshalb muss ich den Lock halten, bis sie einschlägt. Wenn das Ziel aus dem Kegel wandert, bricht der Lock, das Echo verschwindet, und die Rakete fliegt blind geradeaus weiter.“ |
| 10 | 1:25 | Einschlag, die Drohne ist weg, das Ergebnis wird angezeigt | – | „Treffer. Das ist die ganze Kette: suchen, Track bilden lassen, locken, schießen, Lock halten.“ |
| 11 | 1:35 | *(Optional, zweiter Take)* Lock aufbauen, schießen, dann sofort **Esc**. Die Rakete fliegt vorbei | E, Space, Esc | „Zum Vergleich: Wenn ich den Lock direkt nach dem Schuss löse, verliert die Rakete ihre Führung und geht daneben.“ |
| 12 | 1:50 | Abschlusskarte | – | „Nächstes Mal: die VIM-220, die das selbst kann.“ |

**Tipps für den Take**
- Szene 11 braucht eine zweite Drohne, also einen Neustart (**M** → Duel).
- Nach dem Abschuss endet das Szenario. Schneide vorher, wenn du keinen
  Ergebnis-Bildschirm im Video willst.

---

## Video 2: Cover. VIM-220 mit Wegpunkten um den Felsen

**Ziel:** Fire-and-forget erklären. Die VIM-220 braucht nur einen TWS-Track,
fliegt eine Route, die du vorgibst, und schaltet am Ende ihr eigenes Radar ein.

**Setup:** Menü → `Cover — idle ship behind an asteroid`. Die Drohne steht direkt
hinter dem Asteroiden, von deinem Start aus gesehen. Wie in Duel ist sie eine
**Zieldrohne ohne Gehirn**: kein Chaff, kein Jammer. Ihr Radar sucht nur.

| # | Zeit | Bild / Aktion | Taste | Sprechertext / Einblendung |
|---|------|---------------|-------|-----------------------------|
| 1 | 0:00 | Titelkarte | – | **„Cover: Die VIM-220 und ihre Wegpunkte“** |
| 2 | 0:05 | Startbild. Der Asteroid liegt vor dir, der Ground-Map-Teil des Radars malt ihn. Kein Track | – | „Irgendwo hinter diesem Felsen steht ein Ziel. Mein Radar sieht es nicht. Der Strahl trifft zuerst den Felsen, und das nähere Echo gewinnt. Der Felsen wirft einen Radarschatten.“ |
| 3 | 0:15 | Auf dem RWR ist die Drohne evtl. trotzdem als Emitter zu sehen | – | „Hören kann ich es vielleicht, aber das hilft mir nicht. Den Felsen kann keine Rakete durchfliegen.“ |
| 4 | 0:22 | Seitlich versetzen (Bogen nach links oder rechts), bis die Drohne an der Felskante vorbeischaut | A/D, W | „Also suche ich einen Winkel, aus dem ich an der Kante vorbeisehe.“ |
| 5 | 0:35 | **TWS**-Button anklicken (oder X aus RWS). Track bildet sich | TWS / X | „Diesmal nehme ich **TWS**, Track While Scan. Der Strahl sucht weiter, hält dabei bis zu drei Tracks und lockt nicht. Das Ziel hört nur eine Suche, keinen Lock.“ |
| 6 | 0:45 | **Q**, bis `VIM-220` am Kegelrand steht | Q | „Die VIM-220 ist aktiv radargelenkt. Sie trägt ihr eigenes kleines Radar.“ |
| 7 | 0:50 | **Shift+Klick** neben den Felsen = WP1. **Shift+Klick** hinter den Felsen Richtung Ziel = WP2. Die gelbe Route erscheint | Shift+Klick ×2 | „Jetzt die Route: Der erste Wegpunkt führt um die Felskante, der zweite gibt die Richtung danach vor. So fliegt die Rakete nicht stur auf direktem Weg in den Stein.“ |
| 8 | 1:05 | **Space**. Die Rakete folgt der gelben Linie, die Linie verblasst nach WP1 | Space | „Fox Three. In der ersten Phase fliegt sie die Route und bekommt Updates von meinem TWS-Track.“ |
| 9 | 1:15 | Kegelrand-Anzeige: **RADAR ACTIVE** | – | „Hier: *RADAR ACTIVE*. Ihr Suchkopf ist an. Er schaltet sich nicht nach Zeit ein, sondern wenn sie nah genug ist, dass ihr kleines Radar das Ziel selbst sieht. Ab jetzt braucht sie mich nicht mehr.“ |
| 10 | 1:22 | Selbst abdrehen und wieder hinter den Felsen fliegen | A/D | „Darum heißt das *fire and forget*: Ich kann abdrehen und mich wieder in Deckung bringen.“ |
| 11 | 1:30 | Am RWR der Drohne würde jetzt eine rote **22** erscheinen. Einblendung, falls nötig | – | „Das Ziel merkt es erst jetzt: Sein Warner zeigt eine 22, also den Suchkopf der Rakete, ganz nah.“ |
| 12 | 1:38 | Einschlag | – | „Treffer, um den Felsen herum.“ |
| 13 | 1:45 | Abschlusskarte | – | – |

---

## Video 3: One vs Two. Der Kampf gegen eine Rotte

**Ziel:** Zeigen, dass die KI als **Flight** kämpft: Lead und Wingman, eine
gemeinsame Lagekarte über Datalink und eine Taktik. Der Spieler gewinnt mit
Radarmanagement, Täuschmitteln und Timing, nicht durch Glück.

**Setup:** Menü → **ONE VERSUS TWO**. Du startest am Westrand Richtung Osten.
Die Rotte kommt 1200 px vom Ostrand aus frontal auf dich zu, der Wingman 80 px
neben dem Lead.

Dieses Video ist weniger planbar. Nimm mehrere Kämpfe auf und schneide die
besten Momente zu diesen Kapiteln zusammen. Die Taktik, die die Rotte wählt,
hängt von Abstand und Munition ab (`decision_tree.md`, „Tactics“).

| # | Kapitel | Bild / Aktion | Taste | Sprechertext / Einblendung |
|---|---------|---------------|-------|-----------------------------|
| 1 | Intro | Titelkarte, dann Briefing | – | **„One vs Two“**: „Zwei feindliche Kreuzer, Lead und Wingman, frontal auf mich zu.“ |
| 2 | Erster Kontakt | RWR zeigt zuerst Emitter im Osten, *bevor* ein Track auf dem Scope ist | – | „Das RWR meldet sie zuerst. Mein Radar braucht das Echo hin *und* zurück, die Energie fällt mit der vierten Potenz der Entfernung. Ihr Puls bei mir fällt nur mit dem Quadrat. Wer zuhört, weiß es früher.“ |
| 3 | Ein Kontakt oder zwei? | RWS. Ein einzelner Track erscheint, später teilt er sich in zwei Tracks | R | „Zuerst sehe ich **einen** Kontakt, obwohl es zwei Schiffe sind. Sie fliegen nur 80 px auseinander, und mein Tracker fasst Echos innerhalb seines Fensters zu einem Ziel zusammen. Erst wenn sie sich trennen oder ich nah genug bin, werden zwei daraus.“ |
| 4 | Die Taktik der Rotte | Je nach Kampf: **Bracket** (die zwei fächern nach links und rechts auf) **oder Shooter/Cover** (nur ein Emitter auf dem RWR) | – | *Bracket:* „Sie spreizen sich. Mein Suchkegel ist 60 Grad breit. Wenn sie weiter auseinander sind, kann ich nicht beide in einem Scan halten.“ *Shooter/Cover:* „Auf meinem RWR ist nur **ein** Emitter, der Lead. Der Wingman hat sein Radar aus und schießt über den Datalink auf den Track seines Leads. Der gefährliche ist der, den ich nicht höre.“ |
| 5 | Mein Schuss | TWS, mit **F** ein Ziel wählen (weiße Klammer), VIM-220 abfeuern, danach zweites Ziel mit VIM-220 | X / TWS, F, Q, Space | „TWS hält beide. Mit F wähle ich, wer die erste Rakete bekommt. Zwei VIM-220, zwei Ziele, ohne Lock. Keiner von beiden hört einen roten Lock-Ton von mir.“ |
| 6 | Sie schießen zurück | RWR: rote Raute (Lock) und/oder rote **7** / **22** | – | „Rot heißt Lock. Eine 7 heißt: Dieser Lock führt eine VIM-177, die Gefahr kommt also vom Schützen. Eine 22 ist der Suchkopf einer VIM-220, und die ist schon nah.“ |
| 7 | Verteidigen | Abdrehen, sodass die Bedrohung querab liegt (*beaming*), **T** Chaff, **J** Jammer mit der Nase auf den Schützen | A/D, T, J | „Jetzt verteidigen: Chaff hinter mich. Der Lock-Strahl soll von meinem Rumpf auf die Wolke wandern. Der Jammer wirkt nur in 20 Grad vor meiner Nase. Gegen eine Suche erzeugt er ein Geisterziel, einen Lock kann er nur stören. Querab zur Bedrohung fliegen hilft nur zwischen Felsen, Gas oder Chaff. Im freien Raum ist kein Doppler-Filter aktiv.“ |
| 8 | Crank | Nach dem eigenen Schuss das Ziel an den Kegelrand legen und so abfliegen | A/D | „Nach meinem Schuss *cranke* ich: Ich halte das Ziel gerade noch am Rand meines Kegels. Meine Rakete bekommt weiter Updates, und ich komme nicht näher an ihre Waffen.“ |
| 9 | Nahbereich (optional) | **X** bis IRST, mit **E** die Wärmequelle locken, **Q** bis VIM-90, Space | X, E, Q, Space | „Für den Nahkampf: IRST ist passiv. Mein Sender ist aus, ich sehe nur Wärme, und zwar nur die Richtung, keine Entfernung. Die VIM-90 sucht selbst nach Hitze. Das Ziel bekommt keine Warnung.“ |
| 10 | Ausgang | Beide Kreuzer zerstört, oder der eigene Abschuss als Lehrbeispiel | – | „Zwei gegen einen geht nur mit Timing: zuerst hören, mit TWS schießen, ohne zu locken, verteidigen, wenn es rot wird.“ |

**Tipps für den Take**
- Für Kapitel 4 brauchst du meistens mehrere Versuche. Ob Bracket oder
  Shooter/Cover kommt, entscheidet die Rotte nach Abstand und Raketen.
  Wenn du sie von weit weg auffasst, ist Bracket wahrscheinlicher.
- **M** bringt dich jederzeit zurück ins Menü, also schnell zum nächsten Take.
