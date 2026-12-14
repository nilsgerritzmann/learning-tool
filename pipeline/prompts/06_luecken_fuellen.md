# Schritt 6 Lücken füllen

Wird nur aufgerufen, wenn der Code Lücken gefunden hat.

## Eingabe
Regelwerk:
{{REGELWERK}}
Beispielkarten:
{{BEISPIELE}}
Kapitel: {{KAPITEL_TITEL}}
Bestehende Karten des Kapitels:
{{KARTEN}}
Lücken:
- Folien ohne Karte: {{FEHLENDE_FOLIEN}}
- Fragen ohne Karte: {{FEHLENDE_FRAGEN}}
- Fehlende Punkte aus dem Abdeckungstest: {{FEHLENDE_PUNKTE}}
Kartenzahl: {{KARTENZAHL}}
Zugehörige Folien:
{{FOLIEN}}

## Aufgabe
Schließe jede Lücke genau einmal:
- Passt der fehlende Inhalt in eine bestehende Karte, gib diese Karte vollständig mit ergänzter Rückseite in extended_cards zurück (gleicher card_key).
- Sonst lege eine neue Karte an (new_cards, card_key mit Zusatz "-L1", "-L2", ...). Ist die Obergrenze unter Kartenzahl erreicht, legst du keine neue Karte an, sondern ergänzt die passendste bestehende.
- Ein Punkt, den eine bestehende Karte schon inhaltlich abdeckt, braucht keine neue Karte. Schreibe nichts dazu, was nicht auf den Folien steht.
- Kann eine Lücke nicht aus dem Material geschlossen werden, steht sie in not_covered mit Grund (ref = Foliennummer, qid oder Punkt).
Alle Regeln aus Schritt 5 gelten.
