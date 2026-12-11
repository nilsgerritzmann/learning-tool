# Bauanleitung: Karten aus Skript und Prüfungsmaterial

Anleitung für den Coding-Modus. Ziel ist eine Pipeline im Learning Tool (Repo "learning-tool"), die aus Skripten, Gastvorträgen, Altklausuren und Fragenkatalogen Karteikarten im Stil von Nils erzeugt. Modelle sind Gemini über die Gratis-API, optional Groq.

## 0 Grundprinzip

Das Modell liefert Inhalte. Der Code prüft die Vollständigkeit.
- Jede Folie, jede Prüfungsfrage und jede Karte hat eine ID.
- Nach jedem Schritt prüft der Code, ob jede Folie und jede Frage berücksichtigt ist. Fehlt etwas, folgt ein gezielter Nachfass-Aufruf nur für die Lücke.
- Ausgaben sind immer JSON nach festem Schema. Ungültige Antworten werden mit Fehlermeldung erneut angefragt.
- Kleine Portionen (ein Kapitel mit 15 bis 60 Folien pro Aufruf), damit das Modell nichts überliest.
- Jeder Zwischenstand wird gespeichert. Ein Abbruch setzt am letzten fertigen Schritt fort.

## 1 Vor dem Bauen im Repo klären

Diese Anleitung kennt den Code des Repos nicht. Zuerst lesen und an die bestehende Struktur anpassen:
- Wo und wie die Gemini- und Groq-Keys liegen und wie bisherige Aufrufe gebaut sind
- Wie Karten, Decks und Fächer gespeichert und synchronisiert werden
- Welches Kartenformat das Tool schon hat (Felder, Bilder, Markdown)
- Ob das Repo öffentlich ist

Danach die Dateien aus diesem Paket ins Repo legen
- `pipeline/regeln/regelwerk.md`, `pipeline/regeln/beispielkarten.json`
- `pipeline/prompts/*.md`
- `pipeline/schemas/*.json`
- `pipeline/BAUANLEITUNG.md`, `pipeline/README.md`

Nicht ins Repo
- Ordner `testdaten/` (enthält Nils' eigene Karten) und alle Skripte, Klausuren und PDFs. Urheberrecht der Lehrstühle und persönliche Daten.
  In `.gitignore` eintragen, lokal halten.

Jede fertige Etappe committen und pushen (Nils' Vorgabe), aber nur Code und die Pipeline-Dateien.

## 2 Bedienung im Tool

Neues Fach anlegen
1. Dateien hochladen und je Datei die Art wählen: Skript, Gastvortrag, Altklausur, Übungsklausur, Fragenkatalog.
2. Kurstyp wählen: Hauptvorlesung Theorie, Hauptvorlesung Gesetz/Standards, Vorlesungsreihe mit Praxisreferenten.
3. Klausurtyp wählen: reine Wissensklausur oder mit Rechenteil.
4. Ohne Prüfungsmaterial ein Hinweis in einer Zeile, dass die Auswahl dann geschätzt ist und mehr Karten entstehen.
5. Start. Fortschritt als schlichte Liste der Schritte mit Status. Keine Kästen, keine Erklärtexte (Nils' Vorgabe für UIs: minimal, kompakte Schalter).
6. Danach Prüfansicht (Abschnitt 6), erst dann landen die Karten im Deck.

## 3 Datenmodell

Folien
- Alle Dokumente der Art Skript und Gastvortrag werden in Upload-Reihenfolge zu einer globalen Foliennummerierung zusammengefasst (1 bis N).
- Mapping global → (Dokument, Seite) speichern. Das Modell sieht nur globale Nummern.
- Pro Folie: Text (pdf.js), gerendertes Bild (JPEG, lange Seite max. 1280 px, Qualität ca. 0,7), Flag `bildlastig`.
- `bildlastig` = weniger als 40 Wörter Text, oder viele kurze Zeilen mit Zahlen (Tabelle), oder Text extrem verstreut. Schwellen im Test nachjustieren.

Fragen
- ID je Frage: `E{Dokumentnr}-{local_no}`, z. B. `E2-7a`. Vom Code vergeben, nicht vom Modell.

Job
- Ein Job pro Fach mit Status je Schritt und allen Zwischenergebnissen als JSON.
- Rohantworten des Modells lokal mitspeichern (zum Debuggen), nicht synchronisieren.

## 4 Ablauf

| Schritt | Prompt | Modell | Eingabe | Prüfung im Code |
|---|---|---|---|---|
| A Einlesen | – | – | PDFs | jede Seite hat Text oder Bild |
| B Gliederung | 01 | schnell | erste 2 Zeilen je Folie | Kapitel lückenlos 1 bis N, keine Überschneidung, 15 bis 60 Folien |
| C Fragen extrahieren | 02 | stark | Prüfungs-PDF direkt | mindestens 1 Frage, Anzahl plausibel (siehe unten) |
| D Fragen zuordnen | 03 | stark | Kapitel, Folientitel, Fragen | jede qid genau einmal, Folien existieren |
| E Folien klassifizieren | 04 | stark | Kapiteltext + Bilder bildlastiger Folien | genau ein Eintrag je Folie, Folien mit Frage sind "karte" |
| F Karten erzeugen | 05 | stark | Regelwerk, Beispiele, Karte-Folien mit Bildern, Fragen | jede Karte-Folie in source_slides oder not_covered, jede Frage in question_ids |
| G Lücken füllen | 06 | stark | Lücken aus F oder I | jede Lücke geschlossen oder begründet |
| H Faktencheck | 07 | stark | Karten + Quellfolien | ein Check je Karte |
| I Abdeckungstest | 08 | stark | Fragen, Antwortfolien, Karten | missing_points leer |
| J Dopplungen | 09 | schnell | Kartenpaare über Embedding-Schwelle | – |
| K Prüfansicht | – | Nils | alle Karten mit Markierungen | – |

Reihenfolge der Schleifen
1. B, dann C und D (wenn Prüfungsmaterial da ist), dann pro Kapitel E und F.
2. Nach F prüft der Code die Vollständigkeit. Lücken → G. Höchstens 2 Runden, danach Rest als offene Lücke in die Prüfansicht.
3. H für alle Karten. "korrigiert" übernehmen, "streichen" nicht löschen, sondern in der Prüfansicht als gestrichen zeigen.
4. I pro Kapitel mit Fragen. missing_points → G (1 Runde), neue oder erweiterte Karten → noch einmal H nur für diese.
5. J über alle Karten des Fachs.
6. K.

Prüfung in Schritt C
- Das Modell zählt selbst, aber der Code prüft zusätzlich: Nummern wie "a)", "b)", "Aufgabe 7" per Regex im PDF-Text zählen und mit der Anzahl der extrahierten Fragen vergleichen. Abweichung → Aufruf wiederholen mit Hinweis auf die fehlenden Nummern.

Modelle
- "stark" = bestes Gemini-Modell, das der Gratis-Key zulässt. "schnell" = ein günstigeres Gemini-Modell. Beide als Einstellung, nicht fest im Code. Aktuelle Modellnamen und Limits in der Gemini-Doku nachsehen, diese Anleitung nennt bewusst keine.
- Embeddings für J über die Gemini-Embedding-API.
- Groq optional als Ersatz für H bei Karten ohne Bild, wenn das Gemini-Tageslimit knapp wird. Groq sieht keine Folienbilder.

## 5 Modellaufrufe robust machen

Wrapper für jeden Aufruf
- `responseMimeType: application/json` und `responseSchema` aus `pipeline/schemas`. Falls die API ein Schema-Feature ablehnt (z. B. nullable mit enum), dieses Feld im API-Schema vereinfachen, die strenge Prüfung bleibt im Code.
- Ergebnis immer zusätzlich im Code validieren (ajv oder zod) und danach fachlich prüfen (Abschnitt 4).
- Bei ungültigem JSON oder fehlgeschlagener Prüfung: bis zu 3 Wiederholungen. Die Wiederholung enthält die eigene vorherige Antwort und die konkrete Fehlermeldung ("Folien 341, 352 fehlen", "qid E2-7a in keiner Karte").
- Temperatur 0,2 für Generierung, 0 für Prüfschritte (C, D, E, H, I, J).
- Prompt = `00_gemeinsam.md` + Schritt-Prompt mit ersetzten Platzhaltern. Platzhalter, die nach dem Ersetzen noch `{{` enthalten, sind ein Programmfehler und brechen ab.
- Foliendarstellung im Prompt immer `=== Folie N ===` plus Text. Bilder als eigene Teile direkt nach dem Text mit Beschriftung `Folie N`.
- Große Skripte (VM hat 36 MB) nie als ganzes PDF schicken, sondern Text und ausgewählte Bilder. Prüfungs-PDFs sind klein und dürfen direkt mit.
- Anfragegröße begrenzen. Wird ein Kapitel zu groß (Tokens oder Bildgröße), wird es geteilt.

Limits der Gratis-Keys
- Warteschlange mit höchstens 1 bis 2 parallelen Aufrufen.
- Bei 429 exponentiell warten (z. B. 5 s, 15 s, 45 s, dann Pause bis zur angegebenen Zeit).
- Zähler für Aufrufe pro Tag. Ist das Tageslimit erreicht, pausiert der Job sichtbar und läuft am nächsten Tag weiter.
- Grobe Rechnung pro Kapitel: E 1, F 1, G 0 bis 2, H 1, I 1 Aufruf. Bei 10 Kapiteln also etwa 50 bis 70 Aufrufe plus Embeddings.
- Der Browser-Tab muss während des Laufs offen bleiben. Hinweis in der Oberfläche.

Daten bei Gratis-Keys
- Google darf Eingaben der kostenlosen Gemini-API nach aktuellem Kenntnisstand zur Produktverbesserung nutzen. Vor einer Weitergabe des Tools an andere die aktuellen Bedingungen prüfen.

## 6 Prüfansicht

- Karten nach Kapitel, Vorder- und Rückseite, Folienbild falls gesetzt, Quellfolien per Klick.
- Markierungen in einer Zeile pro Karte, schlicht: abgeleitet, korrigiert, nachgefüllt, gestrichen.
- Oben pro Fach eine kurze Liste offener Punkte: Fragen ohne Karte, Fragen nicht im Skript, Folien in not_covered, unvollständige Abdeckung aus I.
- Aktionen je Karte: übernehmen, bearbeiten, verwerfen. Gestrichene Karten lassen sich zurückholen.
- Übernahme ins Deck mit stabiler Karten-ID (Hash aus Fach und card_key), damit ein späterer Neulauf Karten aktualisiert statt verdoppelt.

## 7 Testplan

Testdaten liegen lokal im Ordner `testdaten/` (nicht im Repo).
- `gold_vm_rechnungslegung.json`: Nils' 18 Karten zu VM Folien 326 bis 389
- `gold_vm_wertorientierung.json`: Nils' 10 Karten zu VM Folien 508 bis 554
- `erwartete_fragen.json`: welche Fragen Schritt C und D für diese Kapitel finden müssen
- `blindtest_auswertung.md`: Ergebnisse der Handtests mit Claude zum Vergleich

Läufe
1. VM komplett mit Fragenkatalog und Übungsklausur, Kurstyp Vorlesungsreihe, Klausurtyp Wissen. Ausgewertet werden nur die zwei Testkapitel.
2. Derselbe Lauf ohne Prüfungsmaterial, nur Kapitel Rechnungslegung, um den Unterschied zu sehen.

Auswertungsskript (lokal, nicht im Tool)
- Jede Gold-Karte mit jeder generierten Karte des Kapitels per Embedding vergleichen (Frage + Rückseite).
- Paare ab etwa 0,8 Ähnlichkeit als Kandidat. Optional entscheidet ein Gemini-Aufruf, ob die generierte Karte die Gold-Karte inhaltlich abdeckt.
- Ausgabe: Trefferquote (Gold-Karten abgedeckt), Anzahl generiert im Verhältnis zu Gold, Liste der verfehlten Gold-Karten, Liste der Karten ohne Gegenstück.

Zielwerte
- Schritt C findet alle Fragen aus `erwartete_fragen.json`.
- Mit Prüfungsmaterial: mindestens 90 % der Gold-Karten abgedeckt, höchstens 1,4-mal so viele Karten wie Gold.
- Faktencheck streicht keine inhaltlich richtige Karte.
- Zum Vergleich der Handtest von Claude: 9 von 10 bzw. 18 von 18 Treffern, 13 bzw. 35 Karten.

Danach liest Nils die Karten der zwei Kapitel selbst. Abweichungen im Stil werden in `regelwerk.md` oder `beispielkarten.json` nachgeschärft, nicht im Code.

## 8 Etappen

1. Einlesen (A) mit globaler Nummerierung, Text, Bildern, bildlastig-Flag. Commit.
2. Aufruf-Wrapper mit Schema, Validierung, Wiederholung, Warteschlange, Tageszähler, Zwischenspeicher. Commit.
3. Schritte B bis F mit Vollständigkeitsprüfung. Commit.
4. G, H, I mit Schleifenlogik. Commit.
5. J und Prüfansicht K, Übernahme ins Deck. Commit.
6. Testlauf nach Abschnitt 7, Ergebnis an Nils.

## 9 Bekannte Grenzen

- Die Regeln stammen aus drei Kursen von Nils und zwei Handtests mit Claude, nicht mit Gemini. Gemini kann Regeln anders auslegen.
- Inhalte, die nur mündlich in der Vorlesung kamen, kann das Tool nicht kennen.
- Prüfungsmaterial zeigt nur einen Ausschnitt möglicher Fragen. Ohne es ist die Auswahl geschätzt.
- Folienbilder werden ganzseitig verwendet, nicht zugeschnitten.

## 10 Stand im Repo (11.12.2026, Version 2.16)

In der App
- "New topic": ein Ablagefeld, Dateiart je Datei per Umschalter (Script, Exam, Outline), automatisch erkannt. Kurs (Theory, Law & rules, Talks) und Klausur (Recall, With maths) als Umschalter, gespeichert am Topic (`course`, `examKind`).
- Ein einzelnes Skript ohne Gliederungsdatei ergibt einen Wissensbaum (`buildTree`): Kapitel, Abschnitte mit Seiten, Konzepte. Mehrere Dateien oder eine Gliederung ergeben die einfache Gliederung wie bisher.
- Karten schreibt die Warteschlange (`queue.js`) Abschnitt für Abschnitt mit `pipeline.writeSection`, sobald der Lernplan sie braucht:
  1. Prüfungsfragen einmal je Topic lesen und Abschnitten zuordnen (`examQuestions` am Topic), dazu einmal das Klausurprofil.
  2. Karten schreiben (Schritt 5). Jede Seite muss in einer Karte oder mit Grund in not_covered stehen. Die Klassifizierung (Schritt 4) entfällt hier, Schritt 5 übernimmt sie.
  3. Lücken füllen (Schritt 6, höchstens 2 Runden), Faktencheck (7), Abdeckungstest gegen die Prüfungsfragen des Abschnitts (8) mit einer weiteren Füllrunde.
  4. Neue Karten, die einer Karte eines anderen Abschnitts ähneln, werden markiert. Dann warten sie als Entwürfe auf die Prüfung.
- Bildlastige Seiten gehen als Bild an Gemini, wenn das Skript-PDF auf diesem Gerät liegt (`localfiles.js`). Karten mit image_slide bekommen die Folie als Bild auf der Antwortseite.
- Abschnitte mit mehr als 45 Seiten werden in Teilen geschrieben. Scheitert die Pipeline aus einem anderen Grund als einem Limit, schreibt der Abschnitt einfache Karten.
- Ein Abschnitt ohne Lerninhalt wird als fertig mit Begründung markiert.
- PL-300 und ältere Topics ohne `course` nutzen weiter die einfachen Karten (`makeCards`).

Testseite
- `tools/karten-test.html` läuft weiter getrennt mit dem vollen Ablauf inklusive Klassifizierung und Dopplungen, für Vergleiche mit Goldkarten.

Abweichungen von dieser Anleitung
- Kein `responseSchema` an Gemini. JSON über `responseMimeType`, Schema im Prompt, Prüfung im Code.
- Dopplungen über gemeinsame Wörter, nicht über Embeddings.
- Klausuren werden als Text gelesen, nicht als PDF geschickt.
- Groq bekommt eine Anfrage, die sein Minutenlimit sprengt, einmal mit weniger Antwortplatz, sonst übernimmt Gemini.

Offen
- Kein Test mit echtem Gemini oder Groq. Alle Browsertests laufen mit gefälschten Antworten.
- Prüfungsfragen werden nur beim ersten Abschnitt gelesen. Kommt später eine Klausur dazu, bleibt die alte Zuordnung.
