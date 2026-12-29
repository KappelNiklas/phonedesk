<img src="assets/icon.svg" width="96" height="96" alt="">

# PhoneDesk

Windows-App, die Android-Handys und -Tablets emuliert. Jedes Gerät läuft in einem eigenen Fenster in Form eines Handys, hat eine Gehäusefarbe nach Wahl und behält Apps und Daten.

Auch dein echtes Android-Handy lässt sich verbinden: Der PC zeigt dann seinen Bildschirm und bedient es mit Maus und Tastatur.

Unter der Haube arbeitet die offizielle Emulator-Engine von Google. Die App startet sie unsichtbar, holt Bild und Ton über gRPC ab und schickt Touch, Tasten und Sensorwerte zurück.

## Voraussetzungen

- Windows 10 oder 11, 64 Bit, Intel oder AMD
- Virtualisierung im BIOS eingeschaltet (AMD: SVM, Intel: VT-x)
- 8 GB RAM, besser 16 GB, und rund 12 GB freier Speicher pro Android-Version

Die Android-Engine und die gewählte Android-Version lädt die App beim Anlegen des ersten Geräts direkt von Google. Ist Android Studio installiert, benutzt sie dessen Engine und Images mit.

## Bedienung

| Eingabe | Wirkung |
| --- | --- |
| Linke Maustaste, Touchscreen | Tippen und wischen |
| Rechte Maustaste, Esc | Zurück |
| Mittlere Maustaste | Startbildschirm |
| Mausrad | Scrollen, mit Umschalt seitlich |
| Strg + Ziehen | Mit zwei Fingern zoomen |
| Tastatur | Schreibt ins aktive Textfeld, auch Umlaute |
| Strg + C, X, V, A, Z | Kopieren, einfügen und so weiter, auch zwischen PC und Gerät |
| Ecke unten rechts ziehen, Strg + Plus, Minus, 0 | Größe des Geräts ändern |
| APK ins Fenster ziehen | Installiert die App |
| Andere Datei ins Fenster ziehen | Kopiert sie in „Downloads“ |

Die Leiste neben dem Gerät hat Ein/Aus, Lautstärke, Drehen, Navigation, Screenshot und Datei laden. An ihrem Griff oder am Gehäuserand lässt sich das Fenster verschieben, die Stecknadel hält es immer im Vordergrund. Die Tasten am Gehäuserand funktionieren auch. Hinter dem Regler-Symbol stecken Akku, Standort, Anrufe, SMS und Mikrofon.

Beim Schließen wird der Zustand gespeichert. Der nächste Start dauert nur wenige Sekunden.

## Echtes Handy verbinden

Du brauchst ein Handy mit Android 10 oder neuer im selben WLAN wie der PC. iPhones gehen nicht.

1. Auf der Startseite auf das Plus klicken und „Echtes Handy“ wählen. Fragt Windows nach der Firewall, „Zulassen“ anklicken.
2. Den QR-Code mit der Handykamera scannen. Es öffnet sich eine Seite, die vom PC kommt.
3. Dort „App laden“ antippen und die App installieren. Weil sie nicht aus dem Play Store kommt, fragen Browser, Android und Play Protect nach.
4. Zurück auf der Seite „Verbinden“ antippen und die Übertragung des ganzen Bildschirms erlauben.
5. Zum Bedienen vom PC in der App bei „Steuerung vom PC“ auf „Erlauben“ tippen und PhoneDesk in den Bedienungshilfen einschalten. Verweigert Android das, zeigt die App den Weg über „Eingeschränkte Einstellungen zulassen“.

Beim nächsten Mal reicht in der App ein Tipp auf „Verbinden“, ohne Code. Braucht es doch einen neuen, scannt ihn auch die App selbst: „Neuen Code scannen“ antippen und die Kamera auf den Code am PC halten.

Maus, Tastatur, Screenshot und Dateien funktionieren wie bei einem emulierten Gerät. Unterschiede:

- Android fragt bei jeder Verbindung, ob es den Bildschirm übertragen darf.
- Wird ein Handy mit Bildschirmsperre gesperrt, beendet neueres Android die Übertragung.
- Geschützte Inhalte wie Banking-Apps, Passwortfelder oder Netflix bleiben schwarz.
- Den Ton spielt der PC, das Handy bleibt solange stumm, auch wenn du dort die Lautstärketasten drückst. Klingeln, Benachrichtigungen und Wecker sind weiter am Handy zu hören. Dafür fragt die App nach „Audio aufnehmen“, das Mikrofon benutzt sie nicht. Manche Apps verbieten das Mitschneiden und bleiben still, Telefonate auch. Die Lautstärketasten im Fenster stellen den PC-Ton ein.
- Das Bild hat höchstens 1920 Pixel an der langen Seite.
- Vor Android 13 gehen beim Tippen nur Text, Rücktaste und Eingabetaste, keine Kürzel mit Strg außer Einfügen.

Die Verbindung läuft nur im eigenen Netzwerk, verschlüsselt mit TLS 1.3. Der QR-Code enthält den Fingerabdruck des PCs und ein Geheimnis, das nur für diese eine Kopplung gilt. Die Seite mit der App ist unverschlüsselt und nur offen, solange der Code zu sehen ist.

## Entwicklung

```
npm install
npm start        # App starten
npm test         # Tests
npm run dist     # Installer und portable EXE nach dist/
npm run icon     # build/icon.ico aus assets/icon.svg erzeugen
npm run companion # Handy-App nach assets/PhoneDesk.apk bauen
```

- `src/main/emulator.js` startet und steuert ein laufendes Gerät
- `src/main/avd.js` verwaltet die angelegten Geräte
- `src/main/setup.js` lädt Engine und Android-Versionen
- `src/main/main.js` öffnet die Fenster und verbindet alles
- `src/main/companion.js` koppelt echte Handys und hält die Verbindung zu ihnen
- `src/ui/` enthält die Oberfläche, `src/ui/pair.html` ist die Seite für das Handy
- `companion/` ist die Handy-App

Die Handy-App braucht zum Bauen ein Android-SDK mit Build-Tools und ein JDK. Der Schlüssel, mit dem sie signiert wird, liegt nicht im Repo, sondern in `%USERPROFILE%.androidphoneemulator-handy.jks`, das Passwort daneben. Beides sichern: Mit einem anderen Schlüssel gebaute Versionen lassen sich nicht über die alte installieren.

Die App hieß früher PhoneEmulator. Ordner und interne Kennungen behalten diesen Namen, damit Updates vorhandene Geräte und gekoppelte Handys finden. Den QR-Code liest die Handy-App mit [ZXing](https://github.com/zxing/zxing) (Apache-Lizenz 2.0).

Geräte und Downloads liegen in `%LOCALAPPDATA%\PhoneEmulator`. Mit der Umgebungsvariable `PHONEEMULATOR_HOME` lässt sich der Ort ändern, mit `PHONEEMULATOR_ONLY_OWN_SDK=1` ignoriert die App ein vorhandenes Android-SDK.

`proto/emulator_controller.proto` stammt aus dem Android-Emulator (Apache License 2.0). Die Schriften Funnel Display und Onest stehen unter der SIL Open Font License, die Symbole kommen von Lucide (ISC), den QR-Code zeichnet qrcode-generator (MIT).
