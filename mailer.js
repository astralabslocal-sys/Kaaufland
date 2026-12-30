// Verschickt alle E-Mails der Website (Zugangsdaten, Passwort-Reset,
// Petitions- und Notfall-Benachrichtigungen).
//
// Zwei Versandwege, in dieser Reihenfolge:
//   1. Resend (https://resend.com) über HTTPS - wenn RESEND_API_KEY gesetzt ist.
//      Funktioniert auch auf Railway Free/Hobby, wo ausgehendes SMTP gesperrt
//      ist ("Connection timeout"). Absender: MAIL_FROM (eigene, bei Resend
//      verifizierte Domain), Standard noreply@taubenprojektdinslaken.de.
//   2. Gmail per SMTP - wenn GMAIL_USER + GMAIL_APP_PASSWORD gesetzt sind
//      (z.B. lokal oder auf Railway Pro).
// Ist keins von beiden gesetzt, wird MAIL_NOT_CONFIGURED geworfen; server.js
// zeigt dann z.B. das neue Passwort direkt im Admin-Bereich an.
// "Antworten" geht an CONTACT_EMAIL bzw. bei Notfallmeldungen an die meldende Person.
'use strict';

const { CONTACT_EMAIL } = require('./contact-fields');

const nodemailer = require('nodemailer');

const DEFAULT_FROM_ADDRESS = 'noreply@taubenprojektdinslaken.de';
const RESEND_TIMEOUT_MS = 15000;

function notConfigured() {
  const err = new Error('E-Mail-Versand ist nicht konfiguriert (RESEND_API_KEY bzw. GMAIL_USER/GMAIL_APP_PASSWORD fehlen).');
  err.code = 'MAIL_NOT_CONFIGURED';
  return err;
}

// Absender für Resend. MAIL_FROM darf eine reine Adresse sein
// ("noreply@domain.de") oder schon einen Namen enthalten ("Name <adresse>").
function resendFrom(displayName) {
  const raw = (process.env.MAIL_FROM || DEFAULT_FROM_ADDRESS).trim();
  if (raw.includes('<')) return raw;
  return `${displayName} <${raw}>`;
}

async function sendViaResend({ displayName, to, replyTo, subject, text, attachments }) {
  const body = {
    from: resendFrom(displayName),
    to: [to],
    subject,
    text,
  };
  if (replyTo) body.reply_to = replyTo;
  if (attachments && attachments.length) {
    body.attachments = attachments.map((a) => ({
      filename: a.filename,
      content: Buffer.from(a.content).toString('base64'),
      content_type: a.contentType,
    }));
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    // Ohne Timeout würde eine hängende Verbindung die Admin-Anfrage blockieren;
    // so greift der Fallback (Zugangsdaten im Admin anzeigen) zügig.
    signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
  });

  if (!res.ok) {
    let detail = '';
    try {
      const data = await res.json();
      detail = data && (data.message || data.error || JSON.stringify(data));
    } catch (_) { /* Antwort ohne JSON */ }
    throw new Error(`Resend ${res.status}: ${detail || res.statusText}`);
  }
}

function getGmailTransporter() {
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) return null;
  // Google zeigt das App-Passwort mit Leerzeichen an (zur Lesbarkeit), z.B.
  // "abcd efgh ijkl mnop" - beim Einfügen in eine Umgebungsvariable landen diese
  // Leerzeichen oft mit drin und lassen die SMTP-Anmeldung fehlschlagen. Deshalb
  // hier defensiv entfernen.
  const appPassword = process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, '');
  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.GMAIL_USER.trim(),
      pass: appPassword,
    },
    // Kurze Timeouts, damit eine hängende Verbindung schnell fehlschlägt und
    // der Fallback (Zugangsdaten im Admin-Bereich anzeigen) zügig greift.
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 10000,
  });
}

// Zentrale Versandfunktion für alle Mails.
// attachments: [{ filename, content (Buffer), contentType }]
async function deliver({ displayName, to, replyTo, subject, text, attachments }) {
  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) {
    return sendViaResend({ displayName, to, replyTo, subject, text, attachments });
  }

  const transporter = getGmailTransporter();
  if (!transporter) throw notConfigured();

  await transporter.sendMail({
    from: `"${displayName}" <${process.env.GMAIL_USER.trim()}>`,
    to,
    replyTo,
    subject,
    text,
    attachments: attachments || [],
  });
}

async function sendWelcomeEmail({ to, name, email, password, loginUrl }) {
  await deliver({
    displayName: 'Taubenprojekt Dinslaken',
    to,
    replyTo: CONTACT_EMAIL,
    subject: 'Dein Zugang zur Taubenprojekt-Dinslaken-Website',
    text: [
      `Hallo ${name},`,
      '',
      'du hast einen Zugang zur Verwaltung der Taubenprojekt-Dinslaken-Website bekommen.',
      '',
      `Login-Seite: ${loginUrl}`,
      `E-Mail: ${email}`,
      `Passwort: ${password}`,
      '',
      'Beim ersten Login musst du dein Passwort ändern.',
      '',
      `Bei Fragen antworte einfach auf diese E-Mail oder schreib an ${CONTACT_EMAIL}.`,
      '',
      'Viele Grüße',
      'Taubenprojekt Dinslaken',
    ].join('\n'),
  });
}

async function sendPasswordResetEmail({ to, name, email, password, loginUrl }) {
  await deliver({
    displayName: 'Taubenprojekt Dinslaken',
    to,
    replyTo: CONTACT_EMAIL,
    subject: 'Dein Passwort wurde zurückgesetzt',
    text: [
      `Hallo ${name},`,
      '',
      'dein Passwort für die Verwaltung der Taubenprojekt-Dinslaken-Website wurde zurückgesetzt.',
      '',
      `Login-Seite: ${loginUrl}`,
      `E-Mail: ${email}`,
      `Neues Passwort: ${password}`,
      '',
      'Beim nächsten Login musst du dir ein eigenes Passwort vergeben.',
      '',
      `Bei Fragen antworte einfach auf diese E-Mail oder schreib an ${CONTACT_EMAIL}.`,
      '',
      'Viele Grüße',
      'Taubenprojekt Dinslaken',
    ].join('\n'),
  });
}

// Benachrichtigung an das Vereins-Postfach (CONTACT_EMAIL), wenn jemand die
// Petition "Ein Taubenhaus für Dinslaken" unterschreibt.
async function sendPetitionNotification({ firstName, lastName, email, plz }) {
  await deliver({
    displayName: 'Taubenprojekt Dinslaken – Website',
    to: CONTACT_EMAIL,
    subject: 'Neue Unterschrift: Ein Taubenhaus für Dinslaken',
    text: [
      'Jemand hat gerade die Petition "Ein Taubenhaus für Dinslaken" unterschrieben:',
      '',
      `Name: ${firstName} ${lastName}`,
      `E-Mail: ${email}`,
      `Postleitzahl: ${plz}`,
    ].join('\n'),
  });
}

// Kontaktanfrage aus dem "E-Mail schreiben"-Fenster an das Vereins-Postfach.
// Immer gleich aufgebaut (Reihenfolge = CONTACT_FIELDS), damit Anfragen
// einfach zu sortieren sind. "Antworten" im Postfach geht direkt an die
// anfragende Person (replyTo).
// fields: [{ label, value }], in Formular-Reihenfolge.
// attachments: [{ filename, content (Buffer), contentType }] - Fotos (optional).
// note: optionaler Zusatzhinweis am Ende (z.B. "Fotos nur im Admin-Bereich").
async function sendContactRequest({ id, subject, replyTo, fields, attachments, note }) {
  const lines = [
    `Neue Notfallmeldung über die Website (Nr. ${id}):`,
    '',
  ];
  for (const f of fields) {
    // Mehrzeilige Werte (Nachricht) eingerückt, damit die Struktur lesbar bleibt.
    const value = String(f.value).includes('\n')
      ? '\n  ' + String(f.value).split('\n').join('\n  ')
      : f.value;
    lines.push(`${f.label}: ${value}`);
  }
  if (note) lines.push('', note);
  lines.push('', 'Antworten auf diese E-Mail gehen direkt an die meldende Person.');

  await deliver({
    displayName: 'Taubenprojekt Dinslaken – Website',
    to: CONTACT_EMAIL,
    replyTo,
    subject,
    text: lines.join('\n'),
    attachments: attachments || [],
  });
}

module.exports = { sendWelcomeEmail, sendPasswordResetEmail, sendPetitionNotification, sendContactRequest };
