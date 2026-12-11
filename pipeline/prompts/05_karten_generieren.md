# Schritt 5 Karten für ein Kapitel erzeugen

## Eingabe
Regelwerk:
{{REGELWERK}}
Beispielkarten im Zielstil:
{{BEISPIELE}}
Kurstyp: {{KURSTYP}}
Klausurtyp: {{KLAUSURTYP}}   (wissen | mit_rechenteil)
Kapitel: {{KAPITEL_TITEL}}
Sprache der Karten: Sprache des Skripts ({{SPRACHE}})
Fragen zu diesem Kapitel (jede muss am Ende von mindestens einer Karte beantwortet werden):
{{FRAGEN_DES_KAPITELS}}
Folien mit decision "karte" (Text, Folienbilder angehängt):
{{FOLIEN_KARTE}}

## Aufgabe
Erzeuge die Karten für dieses Kapitel nach Regelwerk und im Stil der Beispielkarten.
Die Beispielkarten zeigen nur Stil und Aufbau von Frage und Rückseite. Ihre Inhalte gehören nicht zu diesem Kapitel und werden nicht übernommen.

Pflichten
1. Jede Folie aus der Eingabe steht in source_slides mindestens einer Karte. Wenn eine Folie trotzdem keine Karte bekommt, steht sie in not_covered mit Grund.
2. Jede Frage steht in question_ids mindestens einer Karte, deren Rückseite die Frage vollständig beantwortet. Mehrteilige Fragen werden in allen Teilen beantwortet.
3. Die Vorderseite darf die Formulierung einer Prüfungsfrage übernehmen. Wenn die Frage einen konkreten Fall enthält, formulierst du sie allgemein.
4. Fragt eine Prüfungsfrage nach Zweck, Vorteil oder Begründung und das Skript sagt es nicht ausdrücklich, leitest du die Antwort aus dem Skript ab, kennzeichnest die Zeile mit "(abgeleitet)" und setzt derived = true.
5. Alles andere auf der Rückseite muss so im Material stehen. Fachbegriffe, Zahlen, Schwellenwerte, Autoren und Paragraphen exakt übernehmen, Paragraphen je nach Kurstyp laut Regelwerk.
6. Keine Rechenbeispiele und keine Rechenkarten. Formeln von Kennzahlen gehören auf die Karte.
7. Wenn eine Tabelle, Matrix oder Grafik die Information trägt, setze image_slide auf diese Folie und schreibe höchstens 3 Textzeilen dazu. Wenn die Folie vollständig als Text wiedergegeben werden kann, nimm Text.
8. chapter_label: "{{KAPITEL_TITEL}}" oder "{{KAPITEL_TITEL}} - Unterkapitel", wenn das Kapitel klar getrennte Blöcke hat.
9. Bündeln wie im Regelwerk. Eine Karte pro Thema, das in einer Klausur als eine Frage kommen könnte.
10. card_key fortlaufend: {{KAPITEL_ID}}-01, {{KAPITEL_ID}}-02, ...

Bevor du antwortest, prüfst du selbst
- Ist jede Frage aus der Liste in question_ids einer Karte?
- Ist jede Folie in source_slides oder not_covered?
- Gibt es zwei Karten, die dasselbe abfragen? Dann zusammenführen.
