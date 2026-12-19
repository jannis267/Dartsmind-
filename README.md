# DartVision (Web-App fürs Handy)

Darts-Zähler mit automatischer Pfeilerkennung über die Kameras von zwei Handys. Läuft im Browser (iPhone und Android), ohne App-Store, ohne Mac. Spielmodi: 301, 501 (Double Out an/aus), Cricket, Around the Clock, 1 bis 4 Spieler mit Profilen und Statistik.

## 1. Online stellen (einmalig, kostenlos)

Kamera und Kopplung gehen im Browser nur über eine https-Adresse. Die Dateien müssen deshalb irgendwo gehostet werden. Zwei einfache Wege:

**GitHub Pages**
1. Auf github.com ein neues öffentliches Repository anlegen, z. B. `dartvision`.
2. „Add file → Upload files“: alle Dateien und Ordner aus diesem Paket hochladen (ohne den Ordner `tests`, der wird nicht gebraucht).
3. „Settings → Pages“, Branch `main`, Ordner `/ (root)`, speichern.
4. Nach 1 bis 2 Minuten ist die App unter `https://DEINNAME.github.io/dartvision/` erreichbar.

**Netlify Drop** (`app.netlify.com/drop`): den Paketinhalt als Ordner oder ZIP hineinziehen, du bekommst sofort einen https-Link.

Wenn du GitHub in den claude.ai-Einstellungen verbindest, kann Claude das Repository für dich anlegen und Pages einschalten.

## 2. Benutzen

1. Link auf beiden Handys öffnen, im Browser-Menü „Zum Home-Bildschirm“ wählen (dann läuft sie wie eine App).
2. **Handy 1 (Host):** „Kameras“ öffnen. Es erscheint ein 6-stelliger Code mit QR-Code.
3. **Handy 2:** „Kameras → Kamera 2“, Code eingeben oder den QR-Code scannen (oder mit der normalen Handykamera scannen, der Link öffnet direkt den Beitritt). Handy 2 bleibt auf diesem Bildschirm, Display an.
4. Handys im Querformat seitlich vor der Scheibe fest aufstellen, ungefähr 90° zueinander versetzt, und nicht mehr anfassen.
5. Auf Handy 1 „Kameras kalibrieren“: pro Kamera vier Drähte außen am Doppelring antippen (20|1, 6|10, 3|19, 11|14). Das grüne Gitter muss auf den Drähten liegen, sonst Punkte nachziehen.
6. „Spiel starten“. Pfeile werden erkannt, sobald sich das Bild beruhigt hat. Unsichere Würfe sind gelb, jeder Wurf lässt sich antippen und auf der Scheibe neu setzen. Fehlt ein Pfeil, einfach die Stelle auf der Scheibe antippen. Pfeile ziehen: „Darts entnommen, weiter“ oder automatisch.

Beide Geräte brauchen Internet (kostenloser Vermittlungsserver von PeerJS für den Verbindungsaufbau). Die Bilddaten laufen danach direkt zwischen den Handys (WebRTC), am besten im selben WLAN.

## Aufbau

```
index.html, style.css, app.js     Oberfläche, Kamera, Kopplung, Spielsteuerung
engine.js                         Geometrie, Kalibrierung, Spiellogik, Checkout, Detektor, Fusion
sw.js, manifest.webmanifest       Installierbar und offline startbar
tests/engine.test.js              Logiktests (node --test tests/engine.test.js)
tests/browser/                    End-to-End-Test mit zwei simulierten Handys (benötigt Playwright)
```

## Erwartungen und Grenzen

- **Nicht auf echten Handys getestet.** Der Ablauf ist im Desktop-Chromium mit Testvideo und simulierter Verbindung geprüft (25 Browser-Tests, 10 Logiktests). Wie gut die Erkennung mit deinen Handys, deinem Licht und deiner Scheibe arbeitet, zeigt erst ein echter Test.
- **98 % Trefferquote sind nicht garantiert.** Die Erkennung nutzt klassische Bildverarbeitung. Gelbe Markierung und schnelle Korrektur fangen Unsicherheiten ab. Für mehr Genauigkeit wäre ein trainiertes Modell der nächste Schritt.
- **Verbindung:** Es gibt keinen TURN-Server. In manchen Netzen (Gast-WLAN, Mobilfunk mit strenger Firewall) kann die Verbindung scheitern. Dann beide Handys ins selbe normale WLAN.
- **iPhone/Safari:** Das Display muss an und die Seite im Vordergrund bleiben, sonst pausiert der Browser die Kamera. Belichtung und Fokus lassen sich dort nicht festsetzen, gleichmäßiges Licht ist wichtiger.
- Vibration gibt es nur auf Android.

## Probleme und Lösungen

| Problem | Lösung |
|---|---|
| Kamera startet nicht | Seite muss über https geöffnet sein, Kamerazugriff im Browser erlauben |
| Fehlwürfe durch Schatten oder Flackerlicht | Gleichmäßiges Licht, Empfindlichkeit in den Einstellungen senken |
| Pfeil wird übersehen | Empfindlichkeit erhöhen, Kamera näher an die Scheibe, Hintergrund hinter der Scheibe nicht zu hell |
| Pfeile verdecken sich | Zweite Kamera um 90° versetzt, unsichere Würfe gelb prüfen |
| Warnung „Kamera verschoben“ | Neu kalibrieren |
| Kopplung findet den Host nicht | Beide online, Code prüfen, gleiches WLAN |
| Akku heiß oder leer | Handys laden lassen, Kamerabild im Spiel ausgeschaltet lassen |
