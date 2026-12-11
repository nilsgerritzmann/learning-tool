# Zurück zu einer älteren Version

In der Nacht zum 11.12.2026 kamen die Versionen 2.7 bis 2.21 dazu. Zwei Stände sind als eigene Branches gesichert:

| Branch | Version | Stand |
|---|---|---|
| `backup-vor-nacht` | 2.6 | vor allen Änderungen der Nacht |
| `backup-vor-pipeline-in-app` | 2.8 | neuer Dialog "New topic" und Wissensbaum, Karten noch auf dem alten Weg |

## Ohne Befehle (am einfachsten)

1. Auf GitHub das Repo öffnen, dann **Settings → Pages**.
2. Unter "Branch" statt `gh-pages` den Backup-Branch wählen, Ordner `/ (root)`, **Save**.
3. Nach etwa einer Minute die App neu öffnen. In der Seitenleiste steht die Versionsnummer.

Zurück zur neuen Version: dort wieder `gh-pages` wählen.

## Mit Befehl

```
git push origin backup-vor-pipeline-in-app:gh-pages --force
```

Danach läuft die ältere Version live. `main` behält die neuen Änderungen. Zurück auf neu mit `git push origin main:gh-pages --force`.

## Deine Daten

Topics, Karten und Lernstand bleiben bei jedem Wechsel erhalten. Ältere Versionen ignorieren die neuen Felder (Kurs, Klausurart, Prüfungsfragen, Konzepte, Folienbilder). Karten aus der neuen Version funktionieren dort als normale Karten.
