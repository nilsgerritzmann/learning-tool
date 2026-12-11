# Paket Kartengenerierung für das Learning Tool

## Inhalt
- `BAUANLEITUNG.md` → Anleitung für den Coding-Modus. Damit anfangen.
- `regeln/regelwerk.md` → wie Nils Karten auswählt und schreibt
- `regeln/beispielkarten.json` → 10 Beispielkarten im Zielstil (ohne die Testkapitel)
- `prompts/00_gemeinsam.md` bis `09_zusammenfuehren.md` → ein Prompt je Schritt, Platzhalter in `{{…}}`
- `schemas/*.json` → JSON-Schema der Modellantwort je Schritt, gleiche Nummer wie der Prompt
- `testdaten/` → Goldkarten und erwartete Fragen der zwei Testkapitel. Nur lokal, nicht ins Repo.

## Platzhalter
| Platzhalter | Inhalt |
|---|---|
| FOLIENTITEL | je Folie "=== Folie N ===" + erste 2 Zeilen |
| ANZAHL_FOLIEN, ANZAHL | Anzahl Folien gesamt bzw. im Kapitel |
| DOKUMENTTYP | altklausur, uebungsklausur, fragenkatalog |
| KAPITEL | Kapitelliste aus Schritt 1 als JSON |
| FRAGEN, FRAGEN_DES_KAPITELS | Fragen mit qid und Text als JSON |
| REGELWERK | Inhalt von regelwerk.md |
| BEISPIELE | Inhalt von beispielkarten.json |
| KURSTYP | hauptvorlesung_theorie, hauptvorlesung_gesetz_standards, vorlesungsreihe_praxis, gastvortrag |
| KLAUSURTYP | wissen, mit_rechenteil |
| QUELLENART | skript, gastvortrag |
| PRUEFUNGSMATERIAL_JA_NEIN | ja, nein |
| KAPITEL_ID, KAPITEL_TITEL, VON, BIS | aus Schritt 1 |
| SPRACHE | Sprache des Skripts (de, en) |
| FOLIEN, FOLIEN_KARTE | "=== Folie N ===" + voller Text, Bilder als eigene Teile |
| KARTEN, KARTE_A, KARTE_B | Karten als JSON |
| FEHLENDE_FOLIEN, FEHLENDE_FRAGEN, FEHLENDE_PUNKTE | vom Code ermittelte Lücken |
| AEHNLICHKEIT | Kosinus-Ähnlichkeit der Embeddings |

## Start im Coding-Modus
`BAUANLEITUNG.md`, `README.md` und die Ordner `regeln`, `prompts`, `schemas` in den Repo-Ordner `pipeline/` legen. `testdaten/` lokal außerhalb des Repos oder per `.gitignore` ausschließen. Dann zum Beispiel:
"Lies pipeline/BAUANLEITUNG.md und den bestehenden Code. Sag mir zuerst, wie du es an die Struktur des Repos anpasst, dann bau Etappe 1."
