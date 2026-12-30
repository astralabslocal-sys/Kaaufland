'use strict';

const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const pgSessionFactory = require('connect-pg-simple');
const bcrypt = require('bcryptjs');
const multer = require('multer');

const { pool, ROLE_LABELS, CONTENT_LABELS, initSchema } = require('./db');
const perms = require('./permissions');
const csrf = require('./csrf');
const { CONTACT_FIELDS, PHOTO_TYPES, PHOTO_MAX_BYTES, CONTACT_EMAIL } = require('./contact-fields');
const {
  sendWelcomeEmail, sendPasswordResetEmail, sendPetitionNotification, sendContactRequest,
} = require('./mailer');

const PgSession = pgSessionFactory(session);
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Ohne SESSION_SECRET wäre das Login-Cookie mit einem öffentlich bekannten
// Standardwert signiert (fälschbar). Statt abzustürzen, nehmen wir dann einen
// zufälligen Wert - Folge: nach jedem Neustart sind alle ausgeloggt. Das ist
// sicher, aber lästig, deshalb die deutliche Warnung im Log.
let sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret) {
  sessionSecret = crypto.randomBytes(32).toString('hex');
  console.warn('[WARNUNG] SESSION_SECRET ist nicht gesetzt - es wird ein zufälliger Wert benutzt. ' +
    'Bitte in Railway unter Variables setzen, sonst wird das Team bei jedem Neustart ausgeloggt.');
}

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.locals.contactEmail = CONTACT_EMAIL; // für alle Views
app.set('trust proxy', 1); // Railway sitzt hinter einem Proxy -> nötig für "secure" Cookies

app.use(express.urlencoded({ extended: true }));
app.use('/css', express.static(path.join(__dirname, 'css')));
app.use('/js', express.static(path.join(__dirname, 'js')));
app.use('/assets', express.static(path.join(__dirname, 'assets')));

app.use(session({
  store: new PgSession({ pool, createTableIfMissing: true }),
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24 * 7, // 7 Tage
  },
}));

// Eingeloggte Person bei JEDER Anfrage frisch aus der Datenbank laden.
// Sonst würde eine gekündigte oder herabgestufte Person mit ihrer alten
// Session (bis zu 7 Tage) weiterhin die alten Rechte behalten.
app.use(async (req, res, next) => {
  try {
    if (req.session.user) {
      const { rows } = await pool.query(
        'SELECT id, name, email, role, active, must_change_password FROM users WHERE id = $1',
        [req.session.user.id]
      );
      const u = rows[0];
      if (!u || !u.active) {
        delete req.session.user;
      } else {
        req.session.user = {
          id: u.id, name: u.name, email: u.email, role: u.role,
          mustChangePassword: u.must_change_password,
        };
      }
    }
    res.locals.currentUser = req.session.user || null;
    res.locals.roleLabels = ROLE_LABELS;
    next();
  } catch (err) {
    next(err);
  }
});

function requireAuth(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  // Vorläufiges Passwort (neu angelegt oder zurückgesetzt): erst ändern,
  // bevor irgendetwas anderes im Admin-Bereich geht.
  if (req.session.user.mustChangePassword && req.path !== '/change-password') {
    return res.redirect('/change-password');
  }
  next();
}

function requireRole(check) {
  return (req, res, next) => {
    if (!req.session.user || !check(req.session.user.role)) {
      return res.status(403).send('Kein Zugriff mit dieser Rolle.');
    }
    next();
  };
}

// Einmal-Meldungen für den Admin-Bereich. Liegen in der Session statt in der
// URL - vorläufige Passwörter landen so nicht im Browserverlauf oder in Logs.
function flash(req, type, message, extra) {
  req.session.flash = { type, message, ...(extra || {}) };
}
function takeFlash(req) {
  const f = req.session.flash || null;
  delete req.session.flash;
  return f;
}
function backToAdmin(req, res, type, message, extra) {
  flash(req, type, message, extra);
  res.redirect('/admin');
}

function formatDate(d) {
  return new Date(d).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
}

function tempPassword() {
  return crypto.randomBytes(9).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
}

// ---------- Einfache Mengenbegrenzung (Spam / Passwort-Raten) ----------
// Alles im Arbeitsspeicher. Ein Aufräum-Timer entfernt alte Einträge, damit
// die Listen bei vielen verschiedenen IPs nicht endlos wachsen.

function createThrottle(windowMs) {
  const map = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [k, v] of map) if (v.since < cutoff) map.delete(k);
  }, 10 * 60 * 1000).unref();
  return map;
}

const lastPostByIp = createThrottle(5000);
const lastPetitionByIp = createThrottle(5000);
const lastContactByIp = createThrottle(20000);

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
const loginFails = createThrottle(LOGIN_WINDOW_MS);

// true, wenn seit dem letzten Eintrag weniger als minGapMs vergangen sind.
function tooSoon(map, key, minGapMs) {
  const now = Date.now();
  const last = map.get(key);
  if (last && now - last.since < minGapMs) return true;
  map.set(key, { since: now });
  return false;
}

// ---------- Öffentliche Seite ----------

async function renderHome(req, res, extra) {
  const { rows: blockRows } = await pool.query('SELECT key, html FROM content_blocks');
  const content = {};
  for (const row of blockRows) content[row.key] = row.html;

  const { rows: messages } = await pool.query(
    'SELECT id, name, body, created_at FROM messages ORDER BY created_at DESC LIMIT 100'
  );

  const petitionStatus = ['danke', 'fehler'].includes(req.query.petition) ? req.query.petition : null;
  const contactStatus = req.query.kontakt === 'danke' ? 'danke' : null;

  res.render('index', {
    content, messages, formatDate, error: null, petitionStatus,
    contactFields: CONTACT_FIELDS, contactStatus, contactErrors: [], contactValues: {},
    ...(extra || {}),
  });
}

app.get('/', async (req, res, next) => {
  try {
    await renderHome(req, res);
  } catch (err) {
    next(err);
  }
});

// Impressum + Datenschutz: Texte kommen (wie der Rest der Seite) aus der
// Datenbank und sind im Admin-Bereich bearbeitbar.
function legalPage(key, title) {
  return async (req, res, next) => {
    try {
      const { rows } = await pool.query('SELECT html FROM content_blocks WHERE key = $1', [key]);
      res.render('legal', { title, html: rows[0] ? rows[0].html : '' });
    } catch (err) {
      next(err);
    }
  };
}
app.get('/impressum', legalPage('impressum_body', 'Impressum'));
app.get('/datenschutz', legalPage('datenschutz_body', 'Datenschutzerklärung'));

// Sehr simpler Spam-Schutz für das öffentliche Gästebuch: Honeypot-Feld +
// Mindestabstand pro IP. Kein Login nötig zum Schreiben.
app.post('/gaestebuch', async (req, res, next) => {
  try {
    const { name, body, website } = req.body;

    if (website) {
      // Honeypot ausgefüllt -> vermutlich ein Bot. Stillschweigend "erfolgreich" tun.
      return res.redirect('/#gaestebuch');
    }

    const trimmedBody = (body || '').trim();
    if (!trimmedBody) {
      return res.redirect('/#gaestebuch');
    }
    if (trimmedBody.length > 1000) {
      return res.status(400).send('Nachricht ist zu lang (maximal 1000 Zeichen).');
    }

    if (tooSoon(lastPostByIp, req.ip || 'unknown', 5000)) {
      // Zu schnell hintereinander -> ignorieren, aber wie Erfolg aussehen lassen.
      return res.redirect('/#gaestebuch');
    }

    const trimmedName = (name || '').trim().slice(0, 80) || null;

    await pool.query(
      'INSERT INTO messages (name, body) VALUES ($1, $2)',
      [trimmedName, trimmedBody.slice(0, 1000)]
    );

    res.redirect('/#gaestebuch');
  } catch (err) {
    next(err);
  }
});

// Petition "Ein Taubenhaus für Dinslaken" - öffentlich, kein Login nötig.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLZ_RE = /^\d{5}$/;
const PHONE_RE = /^[0-9+()\/\-.\s]{5,40}$/;

app.post('/petition', async (req, res, next) => {
  try {
    const { vorname, nachname, email, plz, website, einwilligung } = req.body;

    if (website) {
      // Honeypot ausgefüllt -> vermutlich ein Bot. Trotzdem wie Erfolg aussehen lassen.
      return res.redirect('/?petition=danke#sec-8');
    }

    const firstName = (vorname || '').trim().slice(0, 80);
    const lastName = (nachname || '').trim().slice(0, 80);
    const emailTrim = (email || '').trim().toLowerCase().slice(0, 200);
    const plzTrim = (plz || '').trim().slice(0, 5);

    // Einwilligung zur Speicherung ist Pflicht (Art. 6 Abs. 1 lit. a DSGVO).
    if (!firstName || !lastName || !EMAIL_RE.test(emailTrim) || !PLZ_RE.test(plzTrim) || einwilligung !== 'ja') {
      return res.redirect('/?petition=fehler#sec-8');
    }

    if (tooSoon(lastPetitionByIp, req.ip || 'unknown', 5000)) {
      return res.redirect('/?petition=danke#sec-8');
    }

    try {
      await pool.query(
        'INSERT INTO petition_signatures (first_name, last_name, email, plz) VALUES ($1, $2, $3, $4)',
        [firstName, lastName, emailTrim, plzTrim]
      );
    } catch (e) {
      if (e.code === '23505') {
        // Mit dieser E-Mail wurde schon unterschrieben - nicht verraten, dass es ein Duplikat ist.
        return res.redirect('/?petition=danke#sec-8');
      }
      throw e;
    }

    try {
      await sendPetitionNotification({ firstName, lastName, email: emailTrim, plz: plzTrim });
    } catch (mailErr) {
      // Unterschrift ist in jedem Fall gespeichert.
      console.error('Petitions-Mail fehlgeschlagen:', mailErr.message);
    }

    res.redirect('/?petition=danke#sec-8');
  } catch (err) {
    next(err);
  }
});

// Kontaktformular / Notfallmeldung ("E-Mail schreiben"-Fenster).
// Fragen: contact-fields.js. Jede Meldung wird gespeichert (Admin-Bereich)
// UND per Mail ans Vereins-Postfach geschickt (Fotos als Anhang) - fällt
// der Mailversand aus, geht nichts verloren.
const PHOTO_FIELD = CONTACT_FIELDS.find((f) => f.type === 'file');
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// Gmail nimmt Mails bis ca. 25 MB an (inkl. Umwandlung der Anhänge, ~+33 %).
// Darüber gehen die Fotos nur in den Admin-Bereich.
const MAIL_ATTACH_MAX_BYTES = 15 * 1024 * 1024;

// Fotos nur im Arbeitsspeicher annehmen (Railway löscht Dateien auf dem
// Server bei jedem Neustart) und danach in der Datenbank ablegen.
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: PHOTO_MAX_BYTES,
    files: PHOTO_FIELD ? PHOTO_FIELD.maxFiles : 0,
    fields: 40,
    fieldSize: 100 * 1024,
  },
});

function validateContact(body, files) {
  const values = {};
  const errors = [];
  for (const f of CONTACT_FIELDS) {
    if (f.type === 'file') continue;
    let v = typeof body[f.name] === 'string' ? body[f.name].trim() : '';
    if (f.type !== 'textarea') v = v.replace(/\s+/g, ' ');
    if (f.maxlength) v = v.slice(0, f.maxlength);
    if (f.type === 'email') v = v.toLowerCase();
    values[f.name] = v;
  }
  for (const f of CONTACT_FIELDS) {
    if (f.type === 'file') continue;
    const v = values[f.name];
    const needed = f.required || (f.requiredIf && values[f.requiredIf.field] === f.requiredIf.value);
    if (!v) {
      if (needed) errors.push(f.type === 'radio' ? `Bitte bei „${f.label}“ eine Antwort auswählen.` : `Bitte „${f.label}“ ausfüllen.`);
      continue;
    }
    if (f.type === 'email' && !EMAIL_RE.test(v)) errors.push('Bitte eine gültige E-Mail-Adresse angeben.');
    if (f.type === 'tel' && !PHONE_RE.test(v)) errors.push('Bitte eine gültige Handynummer angeben.');
    if (f.type === 'time' && !TIME_RE.test(v)) errors.push(`Bitte bei „${f.label}“ eine Uhrzeit angeben (z.B. 14:30).`);
    if (f.type === 'radio' && !f.options.includes(v)) errors.push(`Bitte bei „${f.label}“ eine Antwort auswählen.`);
  }
  // Frage 5 ist nur relevant, wenn bei Frage 4 "Nein" gewählt wurde.
  for (const f of CONTACT_FIELDS) {
    if (f.requiredIf && values[f.requiredIf.field] !== f.requiredIf.value) values[f.name] = '';
  }
  for (const file of files) {
    if (!PHOTO_TYPES.includes(file.mimetype)) {
      errors.push(`„${file.originalname}“ ist kein unterstütztes Bild (bitte JPG, PNG, WEBP oder HEIC).`);
    }
  }
  if (body.einwilligung !== 'ja') {
    errors.push('Bitte der Verarbeitung deiner Angaben zustimmen (Datenschutz).');
  }
  return { values, errors };
}

function contactError(req, res, status, errors, values) {
  return renderHome(req, res.status(status), {
    contactStatus: 'fehler', contactErrors: errors, contactValues: values || {},
  });
}

// Dateiname für Anhang/Download säubern (keine Pfade, keine Sonderzeichen).
function safeFilename(name, i) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[^\w.\-äöüÄÖÜß ]+/g, '_').slice(-80);
  return base || `foto-${i + 1}.jpg`;
}

app.post('/kontakt', (req, res, next) => {
  photoUpload.array(PHOTO_FIELD ? PHOTO_FIELD.name : 'fotos')(req, res, (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError) {
        const msg = uploadErr.code === 'LIMIT_FILE_SIZE'
          ? `Ein Foto ist zu groß (höchstens ${Math.round(PHOTO_MAX_BYTES / 1024 / 1024)} MB pro Foto).`
          : uploadErr.code === 'LIMIT_FILE_COUNT' || uploadErr.code === 'LIMIT_UNEXPECTED_FILE'
            ? `Bitte höchstens ${PHOTO_FIELD.maxFiles} Fotos hochladen.`
            : 'Die Meldung konnte nicht gelesen werden. Bitte erneut versuchen.';
        return contactError(req, res, 400, [msg, 'Bitte die Fotos erneut auswählen.'], {}).catch(next);
      }
      return next(uploadErr);
    }
    handleContact(req, res).catch(next);
  });
});

async function handleContact(req, res) {
  const files = req.files || [];
  if (req.body.website) {
    // Honeypot -> Bot. Wie Erfolg aussehen lassen.
    return res.redirect('/?kontakt=danke#kontakt');
  }

  const { values, errors } = validateContact(req.body, files);
  if (errors.length) {
    // Ausgewählte Fotos kann der Browser nach dem Neuladen nicht behalten.
    if (files.length) errors.push('Bitte die Fotos erneut auswählen.');
    return contactError(req, res, 400, errors, values);
  }

  // Echte Meldungen (Notfälle!) NICHT stillschweigend verwerfen, sondern
  // ehrlich sagen, dass man kurz warten soll.
  if (tooSoon(lastContactByIp, req.ip || 'unknown', 20000)) {
    const msgs = ['Du hast gerade schon eine Meldung geschickt. Bitte warte ein paar Sekunden und versuche es dann erneut.'];
    if (files.length) msgs.push('Bitte die Fotos erneut auswählen.');
    return contactError(req, res, 429, msgs, values);
  }

  const photos = files.map((f, i) => ({ filename: safeFilename(f.originalname, i), mime: f.mimetype, data: f.buffer }));
  const fieldList = CONTACT_FIELDS.map((f) => ({
    name: f.name,
    label: f.short || f.label,
    value: f.type === 'file'
      ? (photos.length ? `${photos.length} Foto(s)` : 'keine')
      : (values[f.name] || '–'),
  }));
  const summary = `${values.notfall || 'Notfall'} – ${values.fundadresse || ''}`.slice(0, 300);

  const { rows } = await pool.query(
    'INSERT INTO contact_requests (summary, email, data) VALUES ($1, $2, $3) RETURNING id',
    [summary, values.email || '', JSON.stringify(fieldList)]
  );
  const id = rows[0].id;
  for (const p of photos) {
    await pool.query(
      'INSERT INTO contact_photos (request_id, filename, mime, size, data_base64) VALUES ($1, $2, $3, $4, $5)',
      [id, p.filename, p.mime, p.data.length, p.data.toString('base64')]
    );
  }

  const totalBytes = photos.reduce((n, p) => n + p.data.length, 0);
  const attachInMail = totalBytes <= MAIL_ATTACH_MAX_BYTES;
  try {
    await sendContactRequest({
      id,
      subject: `[NOTFALL] ${summary} (Nr. ${id})`,
      replyTo: values.email || undefined,
      fields: fieldList,
      attachments: attachInMail ? photos.map((p) => ({ filename: p.filename, content: p.data, contentType: p.mime })) : [],
      note: photos.length && !attachInMail
        ? 'Die Fotos sind zu groß für eine E-Mail - bitte im Admin-Bereich unter "Kontaktanfragen" ansehen.'
        : null,
    });
    await pool.query('UPDATE contact_requests SET mail_sent = true WHERE id = $1', [id]);
  } catch (mailErr) {
    // Meldung ist gespeichert und im Admin-Bereich sichtbar.
    console.error('Kontakt-Mail fehlgeschlagen:', mailErr.message);
  }

  res.redirect('/?kontakt=danke#kontakt');
}

// ---------- Login / Logout ----------

app.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/admin');
  res.render('login', { error: null, csrfToken: csrf.ensureToken(req) });
});

app.post('/login', csrf.verifyToken, async (req, res, next) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';

    // Schutz gegen Passwort-Raten: nach zu vielen Fehlversuchen von derselben
    // IP für dieselbe E-Mail eine Viertelstunde sperren.
    const failKey = `${req.ip || 'unknown'}|${email}`;
    const fails = loginFails.get(failKey);
    if (fails && fails.count >= LOGIN_MAX_FAILS && Date.now() - fails.since < LOGIN_WINDOW_MS) {
      return res.status(429).render('login', {
        error: 'Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.',
        csrfToken: csrf.ensureToken(req),
      });
    }

    const { rows } = await pool.query(
      'SELECT * FROM users WHERE email = $1 AND active = true',
      [email]
    );
    const user = rows[0];

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      if (fails && Date.now() - fails.since < LOGIN_WINDOW_MS) fails.count += 1;
      else loginFails.set(failKey, { since: Date.now(), count: 1 });
      return res.status(401).render('login', { error: 'E-Mail oder Passwort ist falsch.', csrfToken: csrf.ensureToken(req) });
    }
    loginFails.delete(failKey);

    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.user = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        mustChangePassword: user.must_change_password,
      };
      if (user.must_change_password) {
        return res.redirect('/change-password');
      }
      res.redirect('/admin');
    });
  } catch (err) {
    next(err);
  }
});

app.post('/logout', csrf.verifyToken, (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// ---------- Passwort ändern (erzwungen nach Erstellung durch Admin) ----------

app.get('/change-password', requireAuth, (req, res) => {
  res.render('change-password', { error: null, csrfToken: csrf.ensureToken(req) });
});

app.post('/change-password', requireAuth, csrf.verifyToken, async (req, res, next) => {
  try {
    const { password, password2 } = req.body;
    if (!password || password.length < 8) {
      return res.status(400).render('change-password', { error: 'Passwort muss mindestens 8 Zeichen haben.', csrfToken: csrf.ensureToken(req) });
    }
    if (password !== password2) {
      return res.status(400).render('change-password', { error: 'Die beiden Passwörter stimmen nicht überein.', csrfToken: csrf.ensureToken(req) });
    }
    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      'UPDATE users SET password_hash = $1, must_change_password = false WHERE id = $2',
      [hash, req.session.user.id]
    );
    req.session.user.mustChangePassword = false;
    res.redirect('/admin');
  } catch (err) {
    next(err);
  }
});

// ---------- Admin-Bereich ----------

app.get('/admin', requireAuth, async (req, res, next) => {
  try {
    const role = req.session.user.role;
    const f = takeFlash(req);
    const data = {
      user: req.session.user, perms, roleLabels: ROLE_LABELS, contentLabels: CONTENT_LABELS, formatDate,
      csrfToken: csrf.ensureToken(req),
      notice: f && f.type === 'notice' ? f.message : null,
      error: f && f.type === 'error' ? f.message : null,
      credentials: f && f.credentials ? f.credentials : null,
      contentBlocks: null, users: null, contactRequests: null, signatures: null, signatureCount: 0,
    };

    if (perms.canViewContactRequests(role)) {
      const { rows } = await pool.query(
        'SELECT id, summary, email, data, mail_sent, done, created_at FROM contact_requests ORDER BY done ASC, created_at DESC LIMIT 200'
      );
      const { rows: photoRows } = rows.length
        ? await pool.query('SELECT id, request_id, filename FROM contact_photos ORDER BY id')
        : { rows: [] };
      data.contactRequests = rows.map((r) => {
        let fields = [];
        try { fields = JSON.parse(r.data); } catch (e) { /* kaputter Eintrag -> leer anzeigen */ }
        return { ...r, fields, photos: photoRows.filter((p) => p.request_id === r.id) };
      });
    }

    if (perms.canEditContent(role)) {
      const { rows } = await pool.query('SELECT key, html, updated_at FROM content_blocks ORDER BY key');
      data.contentBlocks = rows;
    }

    const { rows: messages } = await pool.query(
      'SELECT id, name, body, created_at FROM messages ORDER BY created_at DESC LIMIT 200'
    );
    data.messages = messages;

    if (perms.canViewSignatures(role)) {
      const { rows: cnt } = await pool.query('SELECT COUNT(*)::int AS n FROM petition_signatures');
      data.signatureCount = cnt[0].n;
      const { rows } = await pool.query(
        'SELECT id, first_name, last_name, email, plz, created_at FROM petition_signatures ORDER BY created_at DESC LIMIT 500'
      );
      data.signatures = rows;
    }

    if (perms.canCreateUsers(role) || perms.canManageUsers(role)) {
      const { rows: users } = await pool.query(
        'SELECT id, name, email, role, active, must_change_password, created_at FROM users ORDER BY created_at ASC'
      );
      data.users = users;
    }

    res.render('admin', data);
  } catch (err) {
    next(err);
  }
});

// Texte bearbeiten (Owner + Admin)
app.post('/admin/content/:key', requireAuth, requireRole(perms.canEditContent), csrf.verifyToken, async (req, res, next) => {
  try {
    const { key } = req.params;
    const html = req.body.html || '';
    await pool.query(
      'UPDATE content_blocks SET html = $1, updated_at = now(), updated_by = $2 WHERE key = $3',
      [html, req.session.user.id, key]
    );
    backToAdmin(req, res, 'notice', 'Text gespeichert.');
  } catch (err) {
    next(err);
  }
});

// Gästebuch moderieren (jeder eingeloggte Mitarbeiter)
app.post('/admin/messages/:id/edit', requireAuth, requireRole(perms.canModerateMessages), csrf.verifyToken, async (req, res, next) => {
  try {
    const { id } = req.params;
    const body = (req.body.body || '').trim().slice(0, 1000);
    if (!body) return backToAdmin(req, res, 'error', 'Nachricht darf nicht leer sein.');
    await pool.query(
      'UPDATE messages SET body = $1, edited_at = now(), edited_by = $2 WHERE id = $3',
      [body, req.session.user.id, id]
    );
    backToAdmin(req, res, 'notice', 'Nachricht aktualisiert.');
  } catch (err) {
    next(err);
  }
});

app.post('/admin/messages/:id/delete', requireAuth, requireRole(perms.canModerateMessages), csrf.verifyToken, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM messages WHERE id = $1', [req.params.id]);
    backToAdmin(req, res, 'notice', 'Nachricht gelöscht.');
  } catch (err) {
    next(err);
  }
});

// Kontaktanfragen: erledigt/offen umschalten (alle), löschen (Owner + Admin)
app.post('/admin/contact/:id/done', requireAuth, requireRole(perms.canViewContactRequests), csrf.verifyToken, async (req, res, next) => {
  try {
    await pool.query(
      'UPDATE contact_requests SET done = NOT done, done_by = $1 WHERE id = $2',
      [req.session.user.id, Number(req.params.id)]
    );
    backToAdmin(req, res, 'notice', 'Status der Anfrage geändert.');
  } catch (err) {
    next(err);
  }
});

// Foto einer Meldung anzeigen (nur für eingeloggte Mitarbeiter).
app.get('/admin/contact/:id/foto/:photoId', requireAuth, requireRole(perms.canViewContactRequests), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT filename, mime, data_base64 FROM contact_photos WHERE id = $1 AND request_id = $2',
      [Number(req.params.photoId), Number(req.params.id)]
    );
    if (!rows[0] || !PHOTO_TYPES.includes(rows[0].mime)) return res.status(404).send('Foto nicht gefunden.');
    res.set('Content-Type', rows[0].mime);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, max-age=3600');
    res.set('Content-Disposition', `inline; filename="${rows[0].filename.replace(/"/g, '')}"`);
    res.send(Buffer.from(rows[0].data_base64, 'base64'));
  } catch (err) {
    next(err);
  }
});

app.post('/admin/contact/:id/delete', requireAuth, requireRole(perms.canDeleteContactRequests), csrf.verifyToken, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM contact_photos WHERE request_id = $1', [Number(req.params.id)]);
    await pool.query('DELETE FROM contact_requests WHERE id = $1', [Number(req.params.id)]);
    backToAdmin(req, res, 'notice', 'Anfrage gelöscht.');
  } catch (err) {
    next(err);
  }
});

// Petitions-Unterschriften: löschen (z.B. Widerruf) und als CSV exportieren
app.post('/admin/signatures/:id/delete', requireAuth, requireRole(perms.canViewSignatures), csrf.verifyToken, async (req, res, next) => {
  try {
    await pool.query('DELETE FROM petition_signatures WHERE id = $1', [Number(req.params.id)]);
    backToAdmin(req, res, 'notice', 'Unterschrift gelöscht.');
  } catch (err) {
    next(err);
  }
});

function csvCell(v) {
  let s = String(v == null ? '' : v);
  // Schutz gegen "Formel-Injektion" beim Öffnen in Excel.
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

app.get('/admin/petition.csv', requireAuth, requireRole(perms.canViewSignatures), async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      'SELECT first_name, last_name, email, plz, created_at FROM petition_signatures ORDER BY created_at ASC'
    );
    const lines = [['Vorname', 'Nachname', 'E-Mail', 'Postleitzahl', 'Unterschrieben am'].map(csvCell).join(';')];
    for (const r of rows) {
      lines.push([r.first_name, r.last_name, r.email, r.plz, formatDate(r.created_at)].map(csvCell).join(';'));
    }
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="petition-unterschriften.csv"');
    // BOM, damit Excel die Umlaute richtig erkennt; Semikolon für deutsches Excel.
    res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
  } catch (err) {
    next(err);
  }
});

// Mitarbeiter anlegen ("einstellen") - Admin und Owner
app.post('/admin/users', requireAuth, requireRole(perms.canCreateUsers), csrf.verifyToken, async (req, res, next) => {
  try {
    const name = (req.body.name || '').trim();
    const email = (req.body.email || '').trim().toLowerCase();
    const role = req.body.role;
    const allowedRoles = ['admin', 'supporter', 'teamler'];

    if (!name || !email || !allowedRoles.includes(role)) {
      return backToAdmin(req, res, 'error', 'Bitte Name, E-Mail und eine gültige Rolle angeben.');
    }

    const password = tempPassword();
    const hash = await bcrypt.hash(password, 12);

    try {
      await pool.query(
        `INSERT INTO users (name, email, password_hash, role, created_by, must_change_password)
         VALUES ($1, $2, $3, $4, $5, true)`,
        [name, email, hash, role, req.session.user.id]
      );
    } catch (e) {
      if (e.code === '23505') {
        return backToAdmin(req, res, 'error', 'Diese E-Mail-Adresse ist bereits vergeben.');
      }
      throw e;
    }

    const loginUrl = `${req.protocol}://${req.get('host')}/login`;
    try {
      await sendWelcomeEmail({ to: email, name, email, password, loginUrl });
      backToAdmin(req, res, 'notice', `Mitarbeiter ${name} angelegt, Zugangsdaten wurden per E-Mail verschickt.`);
    } catch (mailErr) {
      console.error('Mail-Versand fehlgeschlagen:', mailErr.message);
      backToAdmin(req, res, 'notice',
        `Mitarbeiter ${name} angelegt, aber die E-Mail konnte nicht verschickt werden. Bitte Zugangsdaten manuell weitergeben.`,
        { credentials: { email, password } });
    }
  } catch (err) {
    next(err);
  }
});

// Passwort eines Mitarbeiters zurücksetzen - Owner für alle, Admin nur für
// Supporter/Teamler (siehe permissions.canResetPasswordOf). Nicht sich selbst,
// dafür gibt es /change-password.
app.post('/admin/users/:id/reset-password', requireAuth, requireRole(perms.canCreateUsers), csrf.verifyToken, async (req, res, next) => {
  try {
    const targetId = Number(req.params.id);
    if (targetId === req.session.user.id) {
      return backToAdmin(req, res, 'error', 'Dein eigenes Passwort änderst du unter „Passwort ändern", nicht hier.');
    }

    const { rows } = await pool.query('SELECT id, name, email, role FROM users WHERE id = $1', [targetId]);
    if (!rows[0]) {
      return backToAdmin(req, res, 'error', 'Nutzer nicht gefunden.');
    }
    const target = rows[0];

    if (!perms.canResetPasswordOf(req.session.user.role, target.role)) {
      return res.status(403).send('Kein Zugriff: Das Passwort dieses Kontos kann nur der Owner zurücksetzen.');
    }

    const password = tempPassword();
    const hash = await bcrypt.hash(password, 12);
    await pool.query(
      'UPDATE users SET password_hash = $1, must_change_password = true WHERE id = $2',
      [hash, targetId]
    );

    const loginUrl = `${req.protocol}://${req.get('host')}/login`;
    try {
      await sendPasswordResetEmail({ to: target.email, name: target.name, email: target.email, password, loginUrl });
      backToAdmin(req, res, 'notice', `Passwort für ${target.name} wurde zurückgesetzt, neue Zugangsdaten wurden per E-Mail verschickt.`);
    } catch (mailErr) {
      console.error('Mail-Versand fehlgeschlagen:', mailErr.message);
      backToAdmin(req, res, 'notice',
        `Passwort für ${target.name} wurde zurückgesetzt, aber die E-Mail konnte nicht verschickt werden. Bitte Zugangsdaten manuell weitergeben.`,
        { credentials: { email: target.email, password } });
    }
  } catch (err) {
    next(err);
  }
});

// Rolle ändern (befördern/degradieren) - nur Owner
app.post('/admin/users/:id/role', requireAuth, requireRole(perms.canManageUsers), csrf.verifyToken, async (req, res, next) => {
  try {
    const targetId = Number(req.params.id);
    const newRole = req.body.role;
    const validRoles = ['owner', 'admin', 'supporter', 'teamler'];
    if (!validRoles.includes(newRole)) {
      return backToAdmin(req, res, 'error', 'Ungültige Rolle.');
    }
    if (targetId === req.session.user.id) {
      return backToAdmin(req, res, 'error', 'Du kannst deine eigene Rolle nicht ändern.');
    }

    const { rows } = await pool.query('SELECT role FROM users WHERE id = $1', [targetId]);
    if (!rows[0]) return backToAdmin(req, res, 'error', 'Nutzer nicht gefunden.');

    if (rows[0].role === 'owner' && newRole !== 'owner') {
      const { rows: ownerCount } = await pool.query("SELECT COUNT(*)::int AS n FROM users WHERE role = 'owner' AND active = true");
      if (ownerCount[0].n <= 1) {
        return backToAdmin(req, res, 'error', 'Es muss immer mindestens einen Owner geben.');
      }
    }

    await pool.query('UPDATE users SET role = $1 WHERE id = $2', [newRole, targetId]);
    backToAdmin(req, res, 'notice', 'Rolle geändert.');
  } catch (err) {
    next(err);
  }
});

// Zugang entziehen / wieder aktivieren ("kündigen") - nur Owner
app.post('/admin/users/:id/toggle-active', requireAuth, requireRole(perms.canManageUsers), csrf.verifyToken, async (req, res, next) => {
  try {
    const targetId = Number(req.params.id);
    if (targetId === req.session.user.id) {
      return backToAdmin(req, res, 'error', 'Du kannst dir nicht selbst den Zugang entziehen.');
    }

    const { rows } = await pool.query('SELECT role, active FROM users WHERE id = $1', [targetId]);
    if (!rows[0]) return backToAdmin(req, res, 'error', 'Nutzer nicht gefunden.');

    if (rows[0].role === 'owner' && rows[0].active) {
      const { rows: ownerCount } = await pool.query("SELECT COUNT(*)::int AS n FROM users WHERE role = 'owner' AND active = true");
      if (ownerCount[0].n <= 1) {
        return backToAdmin(req, res, 'error', 'Der letzte Owner kann nicht deaktiviert werden.');
      }
    }

    await pool.query('UPDATE users SET active = NOT active WHERE id = $1', [targetId]);
    backToAdmin(req, res, 'notice', 'Status aktualisiert.');
  } catch (err) {
    next(err);
  }
});

// ---------- Fehlerbehandlung ----------

app.use((req, res) => {
  res.status(404).send('404 – Seite nicht gefunden');
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Es ist ein Fehler aufgetreten. Bitte später erneut versuchen.');
});

async function start() {
  await initSchema();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server läuft auf http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Start fehlgeschlagen:', err);
  process.exit(1);
});
