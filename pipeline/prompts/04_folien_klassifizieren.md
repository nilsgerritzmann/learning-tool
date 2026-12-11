# Schritt 4 Folien eines Kapitels klassifizieren

## Eingabe
Regelwerk:
{{REGELWERK}}
Kurstyp: {{KURSTYP}}   (hauptvorlesung_theorie | hauptvorlesung_gesetz_standards | vorlesungsreihe_praxis | gastvortrag)
Quellenart dieses Dokuments: {{QUELLENART}}   (skript | gastvortrag)
Prüfungsmaterial vorhanden: {{PRUEFUNGSMATERIAL_JA_NEIN}}
Kapitel: {{KAPITEL_TITEL}} (Folien {{VON}} bis {{BIS}})
Fragen zu diesem Kapitel:
{{FRAGEN_DES_KAPITELS}}
Folien (Text, bei bildlastigen Folien zusätzlich als Bild angehängt):
{{FOLIEN}}

## Aufgabe
Entscheide für jede Folie von {{VON}} bis {{BIS}} genau einmal:
- decision "karte": Die Folie enthält Inhalt, der nach Regelwerk eine Karte bekommt oder in eine Karte einfließt.
- decision "ueberspringen" mit skip_reason aus der Liste im Schema.

Regeln
1. Jede Folie, die einer Frage zugeordnet ist, ist "karte". Ausnahme nur bei reinen Rechenbeispielen, deren Formel schon auf einer anderen Folie steht.
2. Wenn Prüfungsmaterial vorhanden ist und eine Folie keinen Bezug zu einer Frage hat, ist sie nur "karte", wenn sie einen Kernbegriff oder ein zentrales Konzept des Kapitels enthält. Sonst "detail_ohne_pruefungsbezug".
3. Einstiegsfolien mit Rahmenbedingungen, Motivation oder Trends sind "karte", wenn sie mehrere inhaltliche Stichpunkte haben (nicht nur Zahlen oder Bilder).
4. Eine Folie, die einen Begriff oder eine Kennzahl definiert und die Formel nennt, ist "karte", auch wenn Zahlen oder eine Rechnung dabeistehen (z. B. Abwicklungsergebnis). "rechenbeispiel_uebung" nur, wenn die Folie nichts Neues definiert und nur rechnet.
5. question_ids: alle Fragen, zu deren Antwort die Folie beiträgt.
6. Zähle am Ende nach. Die Liste muss genau {{ANZAHL}} Einträge haben, für jede Foliennummer einen.
