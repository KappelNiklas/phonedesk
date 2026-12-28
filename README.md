<img src="assets/icon.svg" width="96" height="96" alt="">

# PhoneEmulator

Windows-App, die Android-Handys und -Tablets emuliert. Jedes Gerät läuft in einem eigenen Fenster in Form eines Handys, hat eine Gehäusefarbe nach Wahl und behält Apps und Daten.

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

Die Leiste neben dem Gerät hat Ein/Aus, Lautstärke, Drehen, Navigation, Screenshot und Datei laden. An ihr oder am Gehäuse lässt sich das Fenster verschieben. Die Tasten am Gehäuserand funktionieren auch. Hinter dem Regler-Symbol stecken Akku, Standort, Anrufe, SMS und Mikrofon.

Beim Schließen wird der Zustand gespeichert. Der nächste Start dauert nur wenige Sekunden.

## Entwicklung

```
npm install
npm start        # App starten
npm test         # Tests
npm run dist     # Installer und portable EXE nach dist/
npm run icon     # build/icon.ico aus assets/icon.svg und assets/icon-small.svg erzeugen
```

- `src/main/emulator.js` startet und steuert ein laufendes Gerät
- `src/main/avd.js` verwaltet die angelegten Geräte
- `src/main/setup.js` lädt Engine und Android-Versionen
- `src/main/main.js` öffnet die Fenster und verbindet alles
- `src/ui/` enthält die Oberfläche

Geräte und Downloads liegen in `%LOCALAPPDATA%\PhoneEmulator`. Mit der Umgebungsvariable `PHONEEMULATOR_HOME` lässt sich der Ort ändern, mit `PHONEEMULATOR_ONLY_OWN_SDK=1` ignoriert die App ein vorhandenes Android-SDK.

`proto/emulator_controller.proto` stammt aus dem Android-Emulator (Apache License 2.0). Die Schriften Funnel Display und Onest stehen unter der SIL Open Font License, die Symbole kommen von Lucide (ISC).
