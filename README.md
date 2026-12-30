# Taubenhilfe Dinslaken – Website

Website der Bürgerinitiative Taubenhilfe Dinslaken. Seit Version 2.0 mit:

- **Login-Bereich für Mitarbeiter** mit vier Rollen: Owner, Admin, Supporter, Teamler
- **Bearbeitbare Texte**: Owner und Admin können jeden Textabschnitt der Seite direkt im Browser ändern, ohne Code
- **Öffentliches Gästebuch** ganz unten auf der Seite – jeder Besucher kann (mit Namen oder anonym) schreiben, jeder eingeloggte Mitarbeiter kann Einträge moderieren
- **Petition "Ein Taubenhaus für Dinslaken"**: Die Buttons "Jetzt unterschreiben" öffnen ein Fenster (Vorname, Nachname, E-Mail, Postleitzahl, Einwilligung). Jede Unterschrift wird gespeichert und löst eine Benachrichtigung an `taubenprojektdinslaken@gmail.com` aus (nutzt dieselbe Gmail-Einrichtung wie die Zugangsdaten-Mails, siehe unten). Owner/Admin sehen alle Unterschriften im Admin-Bereich, können sie als Excel-Liste (CSV) herunterladen und einzelne löschen.
- **Kontaktformular / Notfallmeldung "E-Mail schreiben"**: Der Button ganz oben im Kopfbereich und der Button unten im Kontakt-Abschnitt öffnen ein Fenster mit den 8 Fragen der Taubenhilfe (Notfall, Fundadresse, Uhrzeit, gesichert? mit "?"-Hinweis, noch vor Ort? – nur bei "Nein", Fotos hochladen – freiwillig, bis zu 3, Mail + freiwillig Handynummer, weitere Hinweise). Jede Meldung kommt gleich aufgebaut als E-Mail mit `[NOTFALL]` im Betreff und den Fotos als Anhang im Vereins-Postfach an ("Antworten" geht direkt an die meldende Person) und wird zusätzlich mit Fotos im Admin-Bereich gespeichert, falls eine Mail nicht ankommt.
- **Impressum und Datenschutzerklärung** unter `/impressum` und `/datenschutz` (Links im Footer), im Admin-Bereich bearbeitbar.

## Vor dem Livegang ausfüllen

1. **Impressum + Datenschutz**: Im Admin-Bereich unter "Texte der Seite bearbeiten" die Angaben in `[ECKIGEN KLAMMERN]` ersetzen (Name, Anschrift der verantwortlichen Person usw.) und den roten Hinweis-Absatz oben löschen. Die Texte sind Vorlagen, keine Rechtsberatung.
2. **Fragen des Kontaktformulars**: stehen alle in `contact-fields.js` (Fragetext, Pflicht ja/nein, Hinweistext hinter dem "?"). Formular, Prüfung, E-Mail und Admin-Ansicht passen sich automatisch an. Werden Fragen geändert, bitte auch Punkt 4 der Datenschutzerklärung anpassen.
3. **Node-Version**: Die Seite braucht jetzt Node 20 oder neuer (steht in `package.json`, Railway nimmt das automatisch).

## Wer darf was?

| Aktion | Owner | Admin | Supporter | Teamler |
|---|---|---|---|---|
| Texte der Seite bearbeiten | ✅ | ✅ | ❌ | ❌ |
| Gästebuch-Nachrichten bearbeiten/löschen | ✅ | ✅ | ✅ | ✅ |
| Neuen Mitarbeiter anlegen ("einstellen") | ✅ | ✅ | ❌ | ❌ |
| Mitarbeiter kündigen / befördern / degradieren | ✅ | ❌ | ❌ | ❌ |
| Passwort anderer zurücksetzen | ✅ alle | nur Supporter/Teamler | ❌ | ❌ |
| Kontaktanfragen ansehen / erledigen | ✅ | ✅ | ✅ | ✅ |
| Kontaktanfragen löschen | ✅ | ✅ | ❌ | ❌ |
| Petitions-Unterschriften ansehen / exportieren / löschen | ✅ | ✅ | ❌ | ❌ |

Wichtig: **Owner und Admin können beide einstellen. Kündigen/befördern kann weiterhin nur der Owner.**
Kündigungen und Rollenänderungen wirken **sofort**, auch wenn die Person gerade eingeloggt ist.
Nach 10 falschen Passwörtern wird der Login für diese E-Mail von dieser Verbindung aus 15 Minuten gesperrt.

Neue Mitarbeiter bekommen beim Anlegen automatisch eine E-Mail mit ihren Zugangsdaten (siehe Gmail-Einrichtung unten) und müssen beim ersten Login ihr Passwort selbst ändern.

## Lokal testen

```bash
npm install
cp .env.example .env   # dann die Werte in .env eintragen
npm start
```

Ohne eine erreichbare Postgres-Datenbank startet der Server nicht – siehe nächster Abschnitt.

**Vorschau ohne Datenbank** (zum Durchklicken, alles wird beim Beenden wieder vergessen):

```bash
npm install --no-save pg-mem
node test/preview.js
```

Dann http://localhost:5590 öffnen. Team-Login: `owner@vorschau.de` / `vorschau123`.

## Deploy auf Railway

### 1. Datenbank hinzufügen

Im Railway-Projekt: **+ New → Database → Add PostgreSQL**. Railway legt automatisch
eine `DATABASE_URL` an.

### 2. Umgebungsvariablen setzen

Im Web-Service (nicht in der Datenbank!) unter **Variables**:

| Variable | Zweck |
|---|---|
| `DATABASE_URL` | Als **Reference** auf die Postgres-Variable des DB-Service verknüpfen |
| `SESSION_SECRET` | Ein langer, zufälliger String (z.B. per Passwort-Generator) |
| `OWNER_NAME`, `OWNER_EMAIL`, `OWNER_PASSWORD` | Erstes Owner-Konto – wird nur beim allerersten Start angelegt |
| `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Erstes Admin-Konto – ebenfalls nur beim allerersten Start |
| `GMAIL_USER` | `taubenhilfedinslaken@gmail.com` (Absender-Konto) |
| `CONTACT_EMAIL` | optional – Empfänger aller Benachrichtigungen + Adresse auf der Website. Standard: `taubenprojektdinslaken@gmail.com` |
| `GMAIL_APP_PASSWORD` | App-Passwort für dieses Gmail-Konto (siehe unten) |
| `NODE_ENV` | `production` |

Danach einmal neu deployen. In den Server-Logs sollte `[seed] Owner-Konto angelegt: ...`
und `[seed] Admin-Konto angelegt: ...` erscheinen. **Wichtig:** Diese Variablen können
danach wieder entfernt werden – sie werden nur beim allerersten Start gebraucht, solange
die Datenbank noch leer ist. Ändert man `OWNER_PASSWORD` später, passiert nichts mehr
(das Passwort ändert man stattdessen im eingeloggten Zustand).

### 3. Gmail-App-Passwort erstellen (für den automatischen Mail-Versand)

1. Bei `taubenhilfedinslaken@gmail.com` einloggen
2. 2-Faktor-Authentifizierung aktivieren (Voraussetzung für App-Passwörter)
3. https://myaccount.google.com/apppasswords öffnen
4. Ein neues App-Passwort erstellen (z.B. Name "Railway")
5. Das angezeigte Passwort als `GMAIL_APP_PASSWORD` in Railway eintragen

Falls das nicht eingerichtet ist, funktioniert alles andere trotzdem – Admin bekommt beim
Anlegen eines neuen Mitarbeiters dann stattdessen die Zugangsdaten direkt im Admin-Bereich
angezeigt, um sie manuell weiterzugeben.

### 4. Domain

Unter **Settings → Networking** eine Domain generieren, oder die eigene Domain
(`taubenhilfedinslaken.com`) verbinden.

## Login

Team-Login erreichbar über den Link "Team-Login" ganz unten im Footer der Website,
oder direkt über `/login`.

## Struktur

```
server.js            Express-App: Routen, Sessions, Rechte-Prüfung
db.js                 Datenbank-Verbindung, Schema, Original-Texte als Startwerte
permissions.js         Zentrale Rechte-Logik (wer darf was)
mailer.js              Versand der Zugangsdaten-E-Mail über Gmail
csrf.js                 Einfacher CSRF-Schutz für die Admin-Formulare
contact-fields.js       Fragen der Notfallmeldung (hier Texte ändern)
views/legal.ejs         Impressum + Datenschutz (Texte kommen aus der Datenbank)
js/contact-modal.js     Öffnet/schließt das Kontaktformular ("E-Mail schreiben")
css/fonts.css, assets/fonts/   Schriften vom eigenen Server (kein Google Fonts, DSGVO)
test/preview.js         Lokale Vorschau ohne Datenbank
views/index.ejs        Die öffentliche Seite (Texte kommen aus der Datenbank)
views/login.ejs         Login-Formular
views/change-password.ejs   Passwort ändern (erzwungen beim ersten Login)
views/admin.ejs          Admin-Dashboard (Texte, Gästebuch, Team – je nach Rolle)
css/styles.css           Styles der öffentlichen Seite
css/admin.css            Styles für Login/Admin-Bereich
assets/logo.png          Logo im Header (freigestellt, transparenter Hintergrund)
js/password-toggle.js    Auge-Icon zum Ein-/Ausblenden von Passwort-Eingaben (Login, Passwort ändern)
js/petition-modal.js     Öffnet/schließt das Petitions-Fenster ("Jetzt unterschreiben")
railway.json             Railway-Konfiguration (Nixpacks, Start-Kommando)
test/smoke.js, test/smoke_http.js   Automatisierte Tests (pg-mem statt echtem Postgres),
                                     nicht für den Produktivbetrieb nötig
```

## Änderungen erneut hochladen

Da dieses Projekt (noch) nicht über Git/GitHub direkt verbunden ist: den kompletten
Inhalt dieses Ordners **außer `node_modules/`** auf github.com im bestehenden Repository über **Add file →
Upload files** hochladen (überschreibt die bestehenden Dateien mit gleichem Namen).
Railway zieht sich bei jedem Push automatisch die neue Version.

Die neuen Tabellen (`contact_requests`) und die neuen Texte (Impressum, Datenschutz)
legt der Server beim ersten Start automatisch an. Bereits im Admin-Bereich geänderte
Texte bleiben unverändert.
