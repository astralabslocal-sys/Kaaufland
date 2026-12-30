// Felder des Kontaktformulars / der Notfallmeldung ("E-Mail schreiben"-Fenster).
// Texte wörtlich nach Vorgabe der Taubenhilfe (WhatsApp vom 29.12.2026).
//
// HIER (und nur hier) werden die Fragen festgelegt. Formular, Prüfung im
// Server, gespeicherte Meldung im Admin-Bereich und die E-Mail an das
// Vereins-Postfach werden alle automatisch aus dieser Liste erzeugt.
//
// Pro Feld:
//   name        technischer Name (nur Kleinbuchstaben/Ziffern/_; nach dem
//               Livegang nicht mehr ändern)
//   number      Nummer der Frage im Formular (leer = gehört zur Frage davor)
//   label       Frage im Formular
//   short       Kurzname für E-Mail und Admin-Bereich
//   type        'text' | 'time' | 'radio' | 'email' | 'tel' | 'textarea' | 'file'
//   required    Pflichtfeld ja/nein
//   requiredIf  Pflicht nur, wenn ein anderes Feld einen bestimmten Wert hat;
//               das Feld wird dann auch nur in diesem Fall angezeigt
//   options     bei 'radio': Auswahlmöglichkeiten
//   hint        Absätze hinter dem "?"-Knopf neben der Frage
//   help        Absätze, die unter dem Feld stehen
//   intro       Text über dem Feld (bei Frage 7)
//   maxlength, placeholder, maxFiles
'use strict';

const CONTACT_FIELDS = [
  {
    name: 'notfall', number: 1, short: 'Notfall', type: 'text', required: true, maxlength: 300,
    label: 'Um welchen Notfall handelt es sich?',
    placeholder: 'z.B. verletzte/schwache Taube',
  },
  {
    name: 'fundadresse', number: 2, short: 'Fundadresse', type: 'text', required: true, maxlength: 300,
    label: 'Fundadresse: Wo wurde der Notfall gefunden/gesichtet?',
  },
  {
    name: 'fundzeit', number: 3, short: 'Fundzeitpunkt', type: 'time', required: true,
    label: 'Fundzeitpunkt: Um welche Uhrzeit wurde der Notfall gefunden/gesichtet?',
  },
  {
    name: 'gesichert', number: 4, short: 'Bereits gesichert?', type: 'radio', required: true,
    options: ['Ja', 'Nein'],
    label: 'Wurde der Notfall bereits gesichert?',
    hint: [
      'Wenn du eine kranke, apathische oder flugunfähige Taube gefunden hast, kannst du versuchen, sie mit einem schnellen, gezielten Griff von hinten zu sichern.',
      'Bist du allerdings ungeübt, ist die Taube noch flugfähig oder liegt eine andere Verletzung bzw. eine Verschnürung vor, solltest du lieber auf Unterstützung durch ein Mitglied unseres Teams warten.',
      'Gerade bei bestimmten Notfällen kann es notwendig sein, einen Kescher einzusetzen oder über ausreichend Erfahrung im sicheren Einfangen von Tauben zu verfügen. Deshalb ist es wichtig, die Situation und den Zustand der Taube zunächst richtig einzuschätzen.',
      'Wenn du dir unsicher bist und die Möglichkeit hast, vor Ort zu bleiben, bis jemand aus unserem Team eintrifft, ist das natürlich ebenfalls eine gute Option.',
    ],
  },
  {
    name: 'vor_ort', number: 5, short: 'Noch vor Ort?', type: 'radio',
    requiredIf: { field: 'gesichert', value: 'Nein' },
    options: ['Ja', 'Nein'],
    label: 'Falls das Tier nicht gesichert wurde, bist du noch vor Ort bzw. hast du die Möglichkeit vor Ort zu bleiben?',
  },
  {
    name: 'fotos', number: 6, short: 'Fotos', type: 'file', required: false, maxFiles: 3,
    label: 'Bitte lade hier ein Foto der Taube hoch, damit wir uns einen ersten Eindruck von ihrem Zustand machen können.',
    help: [
      'Falls du die Taube bereits gesichert hast, bringe sie bitte ausbruchssicher in einem Karton mit ausreichend Luftlöchern und einem kleinen Handtuchnest unter.',
      'Wenn möglich, lade dann zusätzlich ein Foto des Kots hoch. Auch daran können wir erste Hinweise auf den Gesundheitszustand der Taube erkennen.',
    ],
  },
  {
    name: 'email', number: 7, short: 'E-Mail', type: 'email', required: true, maxlength: 200,
    intro: 'Bitte gib mindestens eine Kontaktmöglichkeit an. Die Angabe der Handynummer ist freiwillig, ermöglicht uns aber meist eine deutlich schnellere Rückmeldung.',
    label: 'Mail',
  },
  {
    name: 'handy', short: 'Handynummer', type: 'tel', required: false, maxlength: 40,
    label: 'Handynummer',
  },
  {
    name: 'hinweise', number: 8, short: 'Weitere Hinweise', type: 'textarea', required: false, maxlength: 3000,
    label: 'Weitere Hinweise oder Infos zur Situation?',
  },
];

// Erlaubte Bildformate für Frage 6 (bewusst kein SVG: könnte Skripte enthalten).
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'image/gif'];
const PHOTO_MAX_BYTES = 8 * 1024 * 1024;

// Öffentliche Kontaktadresse (Website-Buttons) und Empfänger aller
// Benachrichtigungen. Per Umgebungsvariable CONTACT_EMAIL überschreibbar.
// Absender bleibt das Gmail-Konto aus GMAIL_USER.
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || 'taubenprojektdinslaken@gmail.com';

module.exports = { CONTACT_FIELDS, PHOTO_TYPES, PHOTO_MAX_BYTES, CONTACT_EMAIL };
