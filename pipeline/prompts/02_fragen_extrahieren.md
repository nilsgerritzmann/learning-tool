# Schritt 2 Prüfungsfragen extrahieren

Ziel: Jede einzelne Frage aus einem Prüfungsdokument als eigenen Eintrag erfassen.

## Eingabe
Dokumenttyp: {{DOKUMENTTYP}}  (altklausur | uebungsklausur | fragenkatalog)
Dokument: Text des Dokuments folgt unten (aus dem PDF gelesen, Layout kann verloren sein)

## Aufgabe
1. Erfasse jede Teilfrage einzeln (7a, 7b, ... bzw. a, b, c je Vorlesung). Keine Frage auslassen, auch keine Rechenaufgabe.
2. Übernimm den Fragetext vollständig. Wenn eine Teilfrage nur mit dem Aufgabenstamm verständlich ist, nimm den nötigen Kontext in "text" auf.
3. Enthält eine Teilfrage mehrere Fragen ("Was ist X? Wie wird es berechnet? Was bedeutet ein Wert > 100%?"), bleibt sie ein Eintrag mit vollem Text.
4. kind:
   - wissen → nennen, definieren, aufzählen
   - erklaeren → erläutern, beschreiben, begründen, abgrenzen
   - rechnen → Berechnung erforderlich
   - transfer → Anwendung auf einen Fall, Beispiel selbst wählen
   - diskussion → Stellung nehmen, beurteilen, diskutieren
5. topic_hint: Kapitel- oder Vorlesungsname aus dem Dokument (z. B. "Aufgabe 7: Rechnungslegung" → "Rechnungslegung"). Sonst leer lassen.
6. Am Ende zählst du selbst nach, ob die Anzahl deiner Einträge der Anzahl der Teilfragen im Dokument entspricht.
