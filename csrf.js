// Minimaler CSRF-Schutz für die Formulare im Admin-Bereich (Synchronizer-Token,
// pro Session). Reicht für dieses kleine interne Tool, ohne externe Abhängigkeit.
'use strict';

const crypto = require('crypto');

function ensureToken(req) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  }
  return req.session.csrfToken;
}

function verifyToken(req, res, next) {
  const sent = req.body && req.body._csrf;
  const expected = req.session.csrfToken;
  // Vergleich in konstanter Zeit, damit sich das Token nicht über
  // Antwortzeiten erraten lässt.
  const ok = typeof sent === 'string' && typeof expected === 'string' &&
    sent.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(expected));
  if (!ok) {
    return res.status(403).send('Ungültige Anfrage (CSRF-Token fehlt oder abgelaufen). Bitte Seite neu laden und erneut versuchen.');
  }
  next();
}

module.exports = { ensureToken, verifyToken };
