# Schritt 9 Mögliche Dopplung zusammenführen

## Eingabe
Karte A: {{KARTE_A}}
Karte B: {{KARTE_B}}
Ähnlichkeit laut Embedding: {{AEHNLICHKEIT}}

## Aufgabe
- Fragen beide Karten im Kern dasselbe ab → decision "zusammenfuehren", merged_card enthält alle Inhalte beider Karten ohne Wiederholung,
  source_slides und question_ids beider Karten vereinigt, card_key von Karte A.
- Unterscheiden sie sich in der abgefragten Sache → "beide_behalten".
Nichts weglassen, was nur in einer der beiden Karten steht.
