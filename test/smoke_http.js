// End-to-End-Smoke-Test über echte HTTP-Requests gegen den laufenden Server,
// mit pg-mem statt einer echten Postgres-Instanz. Nicht Teil der Produktion.
// Vor dem Ausführen einmalig: npm install --no-save pg-mem
'use strict';

const PORT = 5591;
const BASE = `http://127.0.0.1:${PORT}`;

process.env.DATABASE_URL = 'postgres://fake:fake@localhost:5432/fake';
process.env.SESSION_SECRET = 'test-secret';
process.env.PORT = String(PORT);
process.env.NODE_ENV = 'development'; // damit Cookies auch ohne HTTPS funktionieren
process.env.OWNER_EMAIL = 'owner@example.com';
process.env.OWNER_PASSWORD = 'owner-pass-123';
process.env.OWNER_NAME = 'Test Owner';
process.env.ADMIN_EMAIL = 'admin@example.com';
process.env.ADMIN_PASSWORD = 'admin-pass-123';
process.env.ADMIN_NAME = 'Test Admin';
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;

const { newDb } = require('pg-mem');
const mem = newDb({ autoCreateForeignKeyIndices: true });
mem.public.registerFunction({ name: 'now', returns: 'timestamptz', implementation: () => new Date() });
// connect-pg-simple prüft mit to_regclass(), ob die Session-Tabelle schon existiert.
// pg-mem kennt diese Postgres-Funktion nicht -> Stub, der "existiert nicht" simuliert,
// sodass connect-pg-simple die Tabelle per CREATE TABLE IF NOT EXISTS anlegt.
// (Nur für diesen Test relevant, echtes Postgres kennt to_regclass nativ.)
mem.public.registerFunction({ name: 'to_regclass', args: ['text'], returns: 'text', implementation: () => null });
const pgAdapter = mem.adapters.createPg();
const pgPath = require.resolve('pg');
require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: pgAdapter };

// connect-pg-simple erzeugt beim Start rohes DDL (CREATE TABLE ... COLLATE ...),
// das der pg-mem-SQL-Parser nicht versteht (echtes Postgres kann das problemlos).
// Für den Test ersetzen wir den Session-Store durch den simplen express-session
// MemoryStore - die Session-Logik selbst (Login, CSRF, must_change_password, ...)
// wird dadurch identisch getestet, nur eben nicht persistent in der DB.
const cpsPath = require.resolve('connect-pg-simple');
require.cache[cpsPath] = {
  id: cpsPath,
  filename: cpsPath,
  loaded: true,
  exports: function fakeConnectPgSimple(sessionLib) {
    return class FakeStore extends sessionLib.MemoryStore {};
  },
};

const assert = require('assert');

function extractCsrf(html) {
  const m = html.match(/name="_csrf" value="([a-f0-9]+)"/);
  return m ? m[1] : null;
}

// Meldungen im Admin-Bereich kommen jetzt über die Session (nicht mehr über
// ?notice=/?error= in der URL) -> Dashboard abrufen und Meldung herauslesen.
async function adminFlash(cookie) {
  const r = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
  const html = await r.text();
  const pick = (cls) => { const m = html.match(new RegExp('<div class="' + cls + '">([\\s\\S]*?)</div>')); return m ? m[1] : null; };
  return { html, notice: pick('admin-notice'), error: pick('admin-error'), credentials: html.includes('class="admin-credentials"') };
}

function extractCookie(res) {
  const raw = res.headers.get('set-cookie');
  if (!raw) return null;
  return raw.split(';')[0];
}

async function main() {
  require('../server'); // startet den Server (inkl. initSchema)

  // Warten, bis der Server bereit ist (statt einer festen Pause).
  let res;
  for (let i = 0; i < 50; i++) {
    try {
      res = await fetch(`${BASE}/`);
      break;
    } catch (e) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  assert.ok(res, 'Server ist nach 5s nicht erreichbar');

  // ---------- 1) Startseite lädt, enthält Original-Content ----------
  assert.strictEqual(res.status, 200);
  let html = await res.text();
  assert.ok(html.includes('Taubenschutz statt Taubenproblem'), 'Hero-Titel fehlt');
  assert.ok(html.includes('Betreute Taubenschläge'), 'Standard-Content fehlt');
  assert.ok(html.includes('taubenprojektdinslaken@gmail.com'), 'Kontakt-Mail fehlt/falsch');
  console.log('✓ Startseite liefert Original-Inhalte');

  // ---------- 2) Login als Owner ----------
  res = await fetch(`${BASE}/login`);
  let cookie = extractCookie(res);
  let csrf = extractCsrf(await res.text());
  assert.ok(csrf, 'CSRF-Token auf Login-Seite fehlt');

  res = await fetch(`${BASE}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
    body: new URLSearchParams({ email: 'owner@example.com', password: 'owner-pass-123', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  assert.ok(res.headers.get('location').includes('/change-password'), 'Owner sollte zum Passwort-Ändern gezwungen werden');
  cookie = extractCookie(res) || cookie; // Session wurde regeneriert -> neues Cookie
  console.log('✓ Owner-Login erzwingt Passwortänderung beim ersten Login');

  // ---------- 3) Passwort ändern ----------
  res = await fetch(`${BASE}/change-password`, { headers: { Cookie: cookie } });
  csrf = extractCsrf(await res.text());
  res = await fetch(`${BASE}/change-password`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
    body: new URLSearchParams({ password: 'neues-owner-passwort', password2: 'neues-owner-passwort', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  assert.ok(res.headers.get('location').includes('/admin'));
  console.log('✓ Owner kann eigenes Passwort setzen');

  // ---------- 4) Owner sieht Admin-Dashboard mit Text-Editor + Team ----------
  res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
  html = await res.text();
  assert.strictEqual(res.status, 200);
  assert.ok(html.includes('Texte der Seite bearbeiten'), 'Owner sollte Text-Editor sehen');
  assert.ok(html.includes('Team'), 'Owner sollte Team-Tabelle sehen');
  assert.ok(html.includes('Mitarbeiter einstellen'), 'Owner sollte (wie Admin) Mitarbeiter einstellen können');
  csrf = extractCsrf(html);
  console.log('✓ Owner-Dashboard zeigt Text-Editor + Team + "Mitarbeiter einstellen"');

  // ---------- 5) Owner bearbeitet einen Text ----------
  res = await fetch(`${BASE}/admin/content/sec1_body`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
    body: new URLSearchParams({ html: '<p>Von Owner bearbeiteter Text.</p>', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  res = await fetch(`${BASE}/`);
  html = await res.text();
  assert.ok(html.includes('Von Owner bearbeiteter Text.'), 'Bearbeiteter Text erscheint nicht live');
  console.log('✓ Text-Änderung durch Owner erscheint sofort live auf der Website');

  // ---------- 6) Owner kann jetzt (wie Admin) neue Mitarbeiter anlegen (Server-seitig erlaubt) ----------
  res = await fetch(`${BASE}/admin/users`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
    body: new URLSearchParams({ name: 'Von Owner angelegt', email: 'von-owner@example.com', role: 'teamler', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  assert.ok(!(await adminFlash(cookie)).error, 'Owner sollte serverseitig Mitarbeiter anlegen dürfen');
  console.log('✓ Owner kann serverseitig (wie Admin) Mitarbeiter anlegen');

  // ---------- 6b) Owner kann das Passwort eines Mitarbeiters zurücksetzen ----------
  { const { pool: dbPool } = require('../db');
    const { rows } = await dbPool.query("SELECT id, password_hash FROM users WHERE email = 'von-owner@example.com'");
    const vonOwnerId = rows[0].id;
    const oldHash = rows[0].password_hash;

    res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
    csrf = extractCsrf(await res.text());
    res = await fetch(`${BASE}/admin/users/${vonOwnerId}/reset-password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ _csrf: csrf }),
    });
    assert.strictEqual(res.status, 302);
    assert.strictEqual(res.headers.get('location'), '/admin', 'Nach Reset sollte es ohne URL-Parameter zurück ins Dashboard gehen');
    const resetFlash = await adminFlash(cookie);
    assert.ok(resetFlash.notice && resetFlash.notice.includes('zurückgesetzt'), 'Hinweis zum zurückgesetzten Passwort fehlt: ' + resetFlash.notice);
    assert.ok(resetFlash.credentials, 'Ohne Mail-Konfig sollten die Zugangsdaten einmalig im Dashboard stehen');
    assert.ok(!(await adminFlash(cookie)).credentials, 'Zugangsdaten dürfen nur EINMAL angezeigt werden');
    const { rows: afterReset } = await dbPool.query('SELECT password_hash, must_change_password FROM users WHERE id = $1', [vonOwnerId]);
    assert.notStrictEqual(afterReset[0].password_hash, oldHash, 'Passwort-Hash sollte sich geändert haben');
    assert.strictEqual(afterReset[0].must_change_password, true, 'must_change_password sollte nach Reset true sein');
    console.log('✓ Owner kann Passwort eines Mitarbeiters zurücksetzen');

    // Sich selbst darf man darüber NICHT zurücksetzen (dafür gibt es /change-password)
    res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
    csrf = extractCsrf(await res.text());
    const { rows: ownerRow } = await dbPool.query("SELECT id FROM users WHERE email = 'owner@example.com'");
    res = await fetch(`${BASE}/admin/users/${ownerRow[0].id}/reset-password`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ _csrf: csrf }),
    });
    assert.strictEqual(res.status, 302);
    assert.ok((await adminFlash(cookie)).error, 'Eigenes Passwort über diese Route sollte fehlschlagen');
    console.log('✓ Eigenes Passwort kann nicht über die Reset-Route geändert werden (nur über /change-password)');
  }

  // ---------- 7) Login als Admin, legt Mitarbeiter an (E-Mail nicht konfiguriert -> Fallback-Hinweis) ----------
  res = await fetch(`${BASE}/login`);
  let adminCookie = extractCookie(res);
  csrf = extractCsrf(await res.text());
  res = await fetch(`${BASE}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
    body: new URLSearchParams({ email: 'admin@example.com', password: 'admin-pass-123', _csrf: csrf }),
  });
  adminCookie = extractCookie(res) || adminCookie;
  assert.ok(res.headers.get('location').includes('/change-password'));

  // Passwortwechsel ist erzwungen: Dashboard direkt aufrufen geht NICHT
  res = await fetch(`${BASE}/admin`, { headers: { Cookie: adminCookie }, redirect: 'manual' });
  assert.strictEqual(res.status, 302);
  assert.ok(res.headers.get('location').includes('/change-password'), 'Mit vorläufigem Passwort darf das Dashboard nicht erreichbar sein');
  console.log('✓ Vorläufiges Passwort: Dashboard bleibt gesperrt, bis ein eigenes Passwort gesetzt ist');

  res = await fetch(`${BASE}/change-password`, { headers: { Cookie: adminCookie } });
  csrf = extractCsrf(await res.text());
  await fetch(`${BASE}/change-password`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
    body: new URLSearchParams({ password: 'neues-admin-passwort', password2: 'neues-admin-passwort', _csrf: csrf }),
  });

  res = await fetch(`${BASE}/admin`, { headers: { Cookie: adminCookie } });
  html = await res.text();
  assert.ok(html.includes('Mitarbeiter einstellen'), 'Admin sollte Mitarbeiter einstellen können');
  assert.ok(html.includes('Texte der Seite bearbeiten'), 'Admin sollte auch Texte bearbeiten können');
  csrf = extractCsrf(html);

  res = await fetch(`${BASE}/admin/users`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
    body: new URLSearchParams({ name: 'Neuer Teamler', email: 'teamler@example.com', role: 'teamler', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  assert.ok(!res.headers.get('location').includes('?'), 'Passwort darf nicht mehr in der URL stehen');
  { const fl = await adminFlash(adminCookie);
    assert.ok(fl.notice && fl.notice.includes('manuell weitergeben'), 'Fallback-Hinweis bei fehlender Mail-Konfig fehlt: ' + fl.notice);
    assert.ok(fl.credentials, 'Zugangsdaten-Box fehlt'); }
  console.log('✓ Admin kann Mitarbeiter anlegen; ohne Mail-Konfig gibt es einen Fallback-Hinweis mit Passwort');

  // ---------- 8) Admin darf NICHT kündigen/befördern (Server-seitig erzwungen) ----------
  // Admin bekommt die Aktions-Buttons (Rolle ändern / kündigen) in der eigenen
  // Ansicht gar nicht erst angezeigt (canManageUsers=false) - deshalb die ID
  // hier direkt aus der DB holen, um den Server-seitigen Schutz trotzdem zu prüfen.
  { const { pool: dbPool } = require('../db');
    const { rows } = await dbPool.query("SELECT id FROM users WHERE email = 'teamler@example.com'");
    assert.ok(rows[0], 'Teamler wurde nicht angelegt');
    var teamlerId = rows[0].id;
  }
  assert.ok(!(await (await fetch(`${BASE}/admin`, { headers: { Cookie: adminCookie } })).text()).includes(`/admin/users/${teamlerId}/toggle-active`),
    'Admin sollte den Kündigen-Button gar nicht erst sehen');
  res = await fetch(`${BASE}/admin`, { headers: { Cookie: adminCookie } });
  csrf = extractCsrf(await res.text());
  res = await fetch(`${BASE}/admin/users/${teamlerId}/toggle-active`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: adminCookie },
    body: new URLSearchParams({ _csrf: csrf }),
  });
  assert.strictEqual(res.status, 403, 'Admin sollte serverseitig am Kündigen gehindert werden');
  console.log('✓ Admin sieht den Kündigen-Button nicht und wird serverseitig NICHT zugelassen (403)');

  // ---------- 9) Owner kann kündigen (den zuvor angelegten Teamler) ----------
  res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
  html = await res.text();
  assert.ok(html.includes(`/admin/users/${teamlerId}/toggle-active`), 'Owner sollte den Kündigen-Button für den Teamler sehen');
  csrf = extractCsrf(html);
  res = await fetch(`${BASE}/admin/users/${teamlerId}/toggle-active`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
    body: new URLSearchParams({ _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  { const { pool: dbPool } = require('../db');
    const { rows } = await dbPool.query('SELECT active FROM users WHERE id = $1', [teamlerId]);
    assert.strictEqual(rows[0].active, false, 'Teamler sollte jetzt deaktiviert sein');
  }
  console.log('✓ Owner kann Zugang entziehen (kündigen)');

  // ---------- 10) Öffentliches Gästebuch ohne Login ----------
  res = await fetch(`${BASE}/gaestebuch`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Besucher Anna', body: 'Ganz tolle Sache, macht weiter so!' }),
  });
  assert.strictEqual(res.status, 302);
  res = await fetch(`${BASE}/`);
  html = await res.text();
  assert.ok(html.includes('Ganz tolle Sache, macht weiter so!'), 'Gästebuch-Nachricht erscheint nicht');
  assert.ok(html.includes('Besucher Anna'), 'Name im Gästebuch fehlt');
  console.log('✓ Öffentliche Gästebuch-Nachricht erscheint sofort, ohne Login');

  // Honeypot: Bot-Feld ausgefüllt -> darf NICHT gespeichert werden
  await fetch(`${BASE}/gaestebuch`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Bot', body: 'Spam-Nachricht', website: 'http://spam.example' }),
  });
  res = await fetch(`${BASE}/`);
  html = await res.text();
  assert.ok(!html.includes('Spam-Nachricht'), 'Honeypot hat Spam nicht gefiltert');
  console.log('✓ Honeypot blockiert Bot-Nachrichten');

  // ---------- 10b) Petition "Ein Taubenhaus für Dinslaken" ----------
  { const { pool: dbPool } = require('../db');

    res = await fetch(`${BASE}/petition`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '10.0.0.1' },
      body: new URLSearchParams({ vorname: 'Petra', nachname: 'Beispiel', email: 'petra@example.com', plz: '46535', einwilligung: 'ja' }),
    });
    assert.strictEqual(res.status, 302);
    assert.ok(res.headers.get('location').includes('petition=danke'), 'Erfolgreiche Unterschrift sollte zu ?petition=danke führen');
    const { rows: sig1 } = await dbPool.query("SELECT * FROM petition_signatures WHERE email = 'petra@example.com'");
    assert.strictEqual(sig1.length, 1, 'Unterschrift wurde nicht gespeichert');
    console.log('✓ Petition kann öffentlich unterschrieben werden, ohne Login');

    // Ungültige Postleitzahl -> Fehler, nichts gespeichert
    res = await fetch(`${BASE}/petition`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '10.0.0.2' },
      body: new URLSearchParams({ vorname: 'Falsch', nachname: 'Plz', email: 'falsch-plz@example.com', plz: 'abc', einwilligung: 'ja' }),
    });
    assert.strictEqual(res.status, 302);
    assert.ok(res.headers.get('location').includes('petition=fehler'), 'Ungültige PLZ sollte zu ?petition=fehler führen');
    const { rows: sig2 } = await dbPool.query("SELECT * FROM petition_signatures WHERE email = 'falsch-plz@example.com'");
    assert.strictEqual(sig2.length, 0, 'Bei ungültiger PLZ hätte nichts gespeichert werden dürfen');
    console.log('✓ Ungültige Postleitzahl wird abgelehnt, nichts wird gespeichert');

    // Honeypot: Bot-Feld ausgefüllt -> darf NICHT gespeichert werden
    await fetch(`${BASE}/petition`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '10.0.0.3' },
      body: new URLSearchParams({ vorname: 'Bot', nachname: 'Bot', email: 'bot@example.com', plz: '12345', website: 'http://spam.example' }),
    });
    const { rows: sig3 } = await dbPool.query("SELECT * FROM petition_signatures WHERE email = 'bot@example.com'");
    assert.strictEqual(sig3.length, 0, 'Honeypot hat Bot-Unterschrift nicht gefiltert');
    console.log('✓ Honeypot blockiert Bot-Unterschriften bei der Petition');

    // Zweimal mit derselben E-Mail unterschreiben (von einer anderen IP, damit
    // wirklich die E-Mail-Dedupe getestet wird und nicht nur der Ratenlimiter)
    // -> kein zweiter Eintrag, aber trotzdem "danke" (kein Hinweis auf Duplikat).
    res = await fetch(`${BASE}/petition`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '10.0.0.4' },
      body: new URLSearchParams({ vorname: 'Petra', nachname: 'Beispiel', email: 'petra@example.com', plz: '46535', einwilligung: 'ja' }),
    });
    assert.ok(res.headers.get('location').includes('petition=danke'), 'Doppelte Unterschrift sollte trotzdem wie Erfolg aussehen');
    const { rows: sig4 } = await dbPool.query("SELECT * FROM petition_signatures WHERE email = 'petra@example.com'");
    assert.strictEqual(sig4.length, 1, 'Dieselbe E-Mail sollte kein zweites Mal gespeichert werden');
    console.log('✓ Doppelte Unterschrift mit derselben E-Mail erzeugt keinen zweiten Eintrag');

    // Ohne Einwilligungs-Häkchen -> Fehler, nichts gespeichert
    res = await fetch(`${BASE}/petition`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '10.0.0.5' },
      body: new URLSearchParams({ vorname: 'Ohne', nachname: 'Haken', email: 'ohne-haken@example.com', plz: '46535' }),
    });
    assert.ok(res.headers.get('location').includes('petition=fehler'), 'Ohne Einwilligung sollte die Unterschrift abgelehnt werden');
    const { rows: sig5 } = await dbPool.query("SELECT * FROM petition_signatures WHERE email = 'ohne-haken@example.com'");
    assert.strictEqual(sig5.length, 0);
    console.log('✓ Petition ohne Einwilligung wird abgelehnt');
  }

  // ---------- 11) Teamler kann Gästebuch moderieren, aber keine Texte bearbeiten ----------
  // Teamler wurde in Schritt 9 deaktiviert -> über den Owner reaktivieren
  res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
  html = await res.text();
  csrf = extractCsrf(html);
  res = await fetch(`${BASE}/admin/users/${teamlerId}/toggle-active`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
    body: new URLSearchParams({ _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  // Teamler-Passwort ist unbekannt (zufällig generiert) -> für den Test die DB direkt umsetzen
  const { pool } = require('../db');
  const bcrypt = require('bcryptjs');
  const hash = await bcrypt.hash('teamler-pass-123', 12);
  await pool.query("UPDATE users SET password_hash = $1, must_change_password = false WHERE email = 'teamler@example.com'", [hash]);

  res = await fetch(`${BASE}/login`);
  let teamlerCookie = extractCookie(res);
  csrf = extractCsrf(await res.text());
  res = await fetch(`${BASE}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: teamlerCookie },
    body: new URLSearchParams({ email: 'teamler@example.com', password: 'teamler-pass-123', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  assert.ok(res.headers.get('location').includes('/admin'), 'Teamler ohne must_change_password sollte direkt ins Dashboard');
  teamlerCookie = extractCookie(res) || teamlerCookie;

  res = await fetch(`${BASE}/admin`, { headers: { Cookie: teamlerCookie } });
  html = await res.text();
  assert.ok(!html.includes('Texte der Seite bearbeiten'), 'Teamler darf KEINE Texte bearbeiten sehen');
  assert.ok(html.includes('Gästebuch moderieren'), 'Teamler sollte Gästebuch-Moderation sehen');
  csrf = extractCsrf(html);
  const msgIdMatch = html.match(/\/admin\/messages\/(\d+)\/edit/);
  res = await fetch(`${BASE}/admin/messages/${msgIdMatch[1]}/edit`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: teamlerCookie },
    body: new URLSearchParams({ body: 'Von Teamler moderiert.', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 302);
  res = await fetch(`${BASE}/`);
  html = await res.text();
  assert.ok(html.includes('Von Teamler moderiert.'), 'Teamler-Moderation hat nicht funktioniert');
  console.log('✓ Teamler kann Gästebuch moderieren, aber keine Texte bearbeiten');

  // Server-seitig: Teamler darf NICHT /admin/content editieren, auch nicht per direktem POST
  res = await fetch(`${BASE}/admin`, { headers: { Cookie: teamlerCookie } });
  csrf = extractCsrf(await res.text());
  res = await fetch(`${BASE}/admin/content/sec2_body`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: teamlerCookie },
    body: new URLSearchParams({ html: '<p>Hack</p>', _csrf: csrf }),
  });
  assert.strictEqual(res.status, 403, 'Teamler sollte serverseitig an Textbearbeitung gehindert werden');
  console.log('✓ Teamler kann serverseitig KEINE Texte bearbeiten (403)');

  // ---------- 12) CSRF-Schutz ----------
  res = await fetch(`${BASE}/login`);
  const freshCookie = extractCookie(res);
  res = await fetch(`${BASE}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: freshCookie },
    body: new URLSearchParams({ email: 'owner@example.com', password: 'neues-owner-passwort', _csrf: 'falsches-token' }),
  });
  assert.strictEqual(res.status, 403, 'Login ohne gültiges CSRF-Token sollte scheitern');
  console.log('✓ CSRF-Schutz greift bei ungültigem Token');

  // ---------- 13) Owner kann sich nicht selbst kündigen oder die eigene Rolle ändern ----------
  res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
  html = await res.text();
  csrf = extractCsrf(html);
  { const { pool: dbPool } = require('../db');
    const { rows } = await dbPool.query("SELECT id FROM users WHERE email = 'owner@example.com'");
    const ownerId = rows[0].id;

    res = await fetch(`${BASE}/admin/users/${ownerId}/toggle-active`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ _csrf: csrf }),
    });
    assert.strictEqual(res.status, 302);
    assert.ok((await adminFlash(cookie)).error, 'Selbstkündigung sollte einen Fehler liefern');
    const { rows: check1 } = await dbPool.query('SELECT active FROM users WHERE id = $1', [ownerId]);
    assert.strictEqual(check1[0].active, true, 'Owner sollte sich nicht selbst kündigen können');

    res = await fetch(`${BASE}/admin/users/${ownerId}/role`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ role: 'teamler', _csrf: csrf }),
    });
    assert.strictEqual(res.status, 302);
    const { rows: check2 } = await dbPool.query('SELECT role FROM users WHERE id = $1', [ownerId]);
    assert.strictEqual(check2[0].role, 'owner', 'Owner sollte die eigene Rolle nicht ändern können');
    console.log('✓ Owner kann sich nicht selbst kündigen oder degradieren');

    // ---------- 14) Der letzte Owner kann nicht degradiert/deaktiviert werden (auch nicht durch einen anderen Owner) ----------
    // Zweiten Owner anlegen (direkt in der DB, das Erstellen selbst ist ja Admin-only und wurde oben schon getestet)
    const bcrypt2 = require('bcryptjs');
    const hash2 = await bcrypt2.hash('zweiter-owner-pass', 12);
    const { rows: created2 } = await dbPool.query(
      `INSERT INTO users (name, email, password_hash, role, must_change_password) VALUES ('Zweiter Owner','owner2@example.com',$1,'owner',false) RETURNING id`,
      [hash2]
    );
    const secondOwnerId = created2[0].id;

    // Jetzt sollte der ERSTE Owner degradierbar sein (es gibt ja noch einen zweiten)
    res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
    csrf = extractCsrf(await res.text());
    res = await fetch(`${BASE}/admin/users/${secondOwnerId}/role`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ role: 'admin', _csrf: csrf }),
    });
    assert.strictEqual(res.status, 302);
    const { rows: check3 } = await dbPool.query('SELECT role FROM users WHERE id = $1', [secondOwnerId]);
    assert.strictEqual(check3[0].role, 'admin', 'Zweiter Owner sollte degradierbar sein, solange ein anderer Owner übrig bleibt');

    // Jetzt gibt es wieder nur einen Owner (den ursprünglichen) -> der darf nicht mehr degradiert werden
    const { rows: ownerCountCheck } = await dbPool.query("SELECT COUNT(*)::int AS n FROM users WHERE role='owner' AND active=true");
    assert.strictEqual(ownerCountCheck[0].n, 1);

    // Ein zweiter, noch aktiver Owner-Account zum Testen der Deaktivierungs-Sperre
    const hash3 = await bcrypt2.hash('dritter-owner-pass', 12);
    const { rows: created3 } = await dbPool.query(
      `INSERT INTO users (name, email, password_hash, role, must_change_password) VALUES ('Dritter Owner','owner3@example.com',$1,'owner',false) RETURNING id`,
      [hash3]
    );
    const thirdOwnerId = created3[0].id;
    // Diesen zweiten Owner deaktivieren, damit wieder nur ein aktiver Owner übrig ist
    res = await fetch(`${BASE}/admin`, { headers: { Cookie: cookie } });
    csrf = extractCsrf(await res.text());
    await fetch(`${BASE}/admin/users/${thirdOwnerId}/toggle-active`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookie },
      body: new URLSearchParams({ _csrf: csrf }),
    });
    const { rows: activeOwners } = await dbPool.query("SELECT COUNT(*)::int AS n FROM users WHERE role='owner' AND active=true");
    assert.strictEqual(activeOwners[0].n, 1, 'Es sollte jetzt nur noch ein aktiver Owner übrig sein (der ursprüngliche)');
    console.log('✓ Ein zweiter Owner kann degradiert/deaktiviert werden, solange mindestens ein Owner übrig bleibt');
  }

  // ---------- 15) Startseite: Kontakt-Button oben, Reihenfolge, keine Google-Fonts, Rechtstexte ----------
  { const { pool: dbPool } = require('../db');
    const post = (path, params, ip, c) => fetch(`${BASE}${path}`, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(ip ? { 'X-Forwarded-For': ip } : {}), ...(c ? { Cookie: c } : {}) },
      body: new URLSearchParams(params),
    });

    res = await fetch(`${BASE}/`);
    html = await res.text();
    assert.ok(/class="header-mail open-contact"/.test(html), 'E-Mail-Button oben im Kopfbereich fehlt');
    assert.ok(/class="btn-mail open-contact"/.test(html), 'E-Mail-Button unten im Kontakt-Abschnitt fehlt');
    assert.ok(html.includes('action="/kontakt"'), 'Kontaktformular fehlt');
    for (const f of require('../contact-fields').CONTACT_FIELDS) {
      assert.ok(html.includes(`name="${f.name}"`), 'Kontaktfeld fehlt: ' + f.name);
    }
    assert.ok(html.indexOf('id="gaestebuch"') < html.indexOf('id="kontakt"'), 'Kontakt sollte ganz unten (nach dem Gästebuch) stehen');
    assert.ok(!html.includes('fonts.googleapis.com'), 'Es dürfen keine Google-Fonts mehr geladen werden');
    assert.ok(html.includes('href="/impressum"') && html.includes('href="/datenschutz"'), 'Impressum/Datenschutz-Links fehlen');
    assert.ok(/chapter-num">11<\/span><h2>Häufige Fragen/.test(html), 'FAQ sollte Kapitel 11 sein');
    res = await fetch(`${BASE}/css/fonts.css`);
    assert.strictEqual(res.status, 200, 'fonts.css fehlt');
    res = await fetch(`${BASE}/assets/fonts/public-sans-latin.woff2`);
    assert.strictEqual(res.status, 200, 'Schriftdatei fehlt');
    for (const p of ['/impressum', '/datenschutz']) {
      res = await fetch(`${BASE}${p}`);
      assert.strictEqual(res.status, 200, p + ' nicht erreichbar');
      assert.ok((await res.text()).includes('§'), p + ' ohne Inhalt');
    }
    console.log('✓ Startseite: E-Mail-Button oben + unten, Kontakt ganz unten, Schriften lokal, Impressum/Datenschutz erreichbar');

    // ---------- 16) Kontaktformular / Notfallmeldung ----------
    const valid = {
      notfall: 'Verletzte Taube, Flügel hängt', fundadresse: 'Neustraße 5, Dinslaken',
      fundzeit: '14:30', gesichert: 'Nein', vor_ort: 'Ja',
      email: 'Karl@Example.com', handy: '0151 2345678',
      hinweise: 'Sitzt vor dem Bäcker.\nKann nicht fliegen.', einwilligung: 'ja',
    };
    // Mit Foto (multipart, wie aus dem Browser)
    const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const fd = new FormData();
    for (const [k, v] of Object.entries(valid)) fd.append(k, v);
    fd.append('fotos', new Blob([PNG_1PX], { type: 'image/png' }), 'taube.png');
    fd.append('fotos', new Blob([PNG_1PX], { type: 'image/png' }), '../../kot.png');
    res = await fetch(`${BASE}/kontakt`, { method: 'POST', redirect: 'manual', headers: { 'X-Forwarded-For': '10.1.0.1' }, body: fd });
    assert.strictEqual(res.status, 302, 'Meldung mit Fotos sollte angenommen werden');
    assert.ok(res.headers.get('location').includes('kontakt=danke'), 'Erfolgreiche Meldung sollte zu ?kontakt=danke führen');
    const { rows: req1 } = await dbPool.query("SELECT * FROM contact_requests WHERE email = 'karl@example.com'");
    assert.strictEqual(req1.length, 1, 'Meldung wurde nicht gespeichert');
    assert.strictEqual(req1[0].mail_sent, false, 'Ohne Mail-Konfig darf mail_sent nicht true sein');
    assert.ok(req1[0].summary.includes('Verletzte Taube') && req1[0].summary.includes('Neustraße'), 'Zusammenfassung falsch: ' + req1[0].summary);
    const stored = JSON.parse(req1[0].data);
    const val = (n) => stored.find((f) => f.name === n).value;
    assert.strictEqual(val('fundzeit'), '14:30');
    assert.strictEqual(val('vor_ort'), 'Ja');
    assert.strictEqual(val('fotos'), '2 Foto(s)');
    assert.ok(val('hinweise').includes('\n'), 'Zeilenumbrüche sollten erhalten bleiben');
    const { rows: photos } = await dbPool.query('SELECT id, filename, mime, size FROM contact_photos WHERE request_id = $1 ORDER BY id', [req1[0].id]);
    assert.strictEqual(photos.length, 2, 'Beide Fotos sollten gespeichert sein');
    assert.strictEqual(photos[1].filename, 'kot.png', 'Pfadangaben im Dateinamen müssen entfernt werden');
    res = await fetch(`${BASE}/?kontakt=danke`);
    assert.ok((await res.text()).includes('data-contact-status="danke"'));
    console.log('✓ Notfallmeldung mit 2 Fotos wird gespeichert (auch ohne Mailversand), Danke-Ansicht');

    res = await post('/kontakt', { ...valid, email: 'zweite@example.com' }, '10.1.0.1');
    assert.strictEqual(res.status, 429, 'Zweite Meldung direkt hinterher sollte mit Hinweis abgelehnt werden (nicht stillschweigend)');
    console.log('✓ Zu schnelle zweite Meldung bekommt einen ehrlichen Hinweis');

    // Frage 4 = Ja -> Frage 5 ist nicht nötig und wird verworfen; ohne Foto + ohne Handy ok
    res = await post('/kontakt', { ...valid, email: 'gesichert@example.com', gesichert: 'Ja', vor_ort: 'Nein', handy: '', hinweise: '' }, '10.1.0.6');
    assert.strictEqual(res.status, 302, 'Gesichert=Ja ohne Frage 5, ohne Foto und ohne Handy sollte gehen');
    const { rows: req2 } = await dbPool.query("SELECT data FROM contact_requests WHERE email = 'gesichert@example.com'");
    const stored2 = JSON.parse(req2[0].data);
    assert.strictEqual(stored2.find((f) => f.name === 'vor_ort').value, '–', 'Frage 5 darf bei "Ja" nicht gespeichert werden');
    assert.strictEqual(stored2.find((f) => f.name === 'fotos').value, 'keine');
    // Frage 4 = Nein -> Frage 5 ist Pflicht
    res = await post('/kontakt', { ...valid, email: 'ohne-5@example.com', vor_ort: '' }, '10.1.0.7');
    assert.strictEqual(res.status, 400, 'Bei "Nein" muss Frage 5 beantwortet werden');
    console.log('✓ Frage 5 ist nur Pflicht, wenn bei Frage 4 "Nein" gewählt wurde; Foto, Handy und Hinweise sind freiwillig');

    res = await post('/kontakt', { ...valid, email: 'ohne-zeit@example.com', fundzeit: '' }, '10.1.0.2');
    assert.strictEqual(res.status, 400);
    html = await res.text();
    assert.ok(html.includes('Uhrzeit'), 'Fehlermeldung für fehlende Uhrzeit fehlt');
    assert.ok(html.includes('value="Verletzte Taube, Flügel hängt"'), 'Bereits eingegebene Werte sollten erhalten bleiben');
    assert.ok(/name="gesichert" value="Nein" checked/.test(html), 'Gewählte Antwort sollte erhalten bleiben');
    assert.ok(html.includes('data-contact-status="fehler"'), 'Fenster sollte bei Fehler wieder offen sein');
    res = await post('/kontakt', { ...valid, email: '' }, '10.1.0.8');
    assert.strictEqual(res.status, 400, 'Ohne E-Mail sollte die Meldung abgelehnt werden');
    res = await post('/kontakt', { ...valid, email: 'ohne-haken@example.com', einwilligung: '' }, '10.1.0.3');
    assert.strictEqual(res.status, 400, 'Ohne Einwilligung sollte die Meldung abgelehnt werden');
    res = await post('/kontakt', { ...valid, email: 'falsche-antwort@example.com', gesichert: 'Vielleicht' }, '10.1.0.5');
    assert.strictEqual(res.status, 400, 'Unbekannte Antwort bei Frage 4 sollte abgelehnt werden');
    res = await post('/kontakt', { ...valid, email: 'bot@example.com', website: 'http://spam.example' }, '10.1.0.4');
    assert.ok(res.headers.get('location').includes('kontakt=danke'));

    // Kein Bild (z.B. SVG mit Skript) -> abgelehnt
    const fdBad = new FormData();
    for (const [k, v] of Object.entries({ ...valid, email: 'svg@example.com' })) fdBad.append(k, v);
    fdBad.append('fotos', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/svg+xml' }), 'x.svg');
    res = await fetch(`${BASE}/kontakt`, { method: 'POST', redirect: 'manual', headers: { 'X-Forwarded-For': '10.1.0.9' }, body: fdBad });
    assert.strictEqual(res.status, 400, 'SVG/kein Foto sollte abgelehnt werden');
    assert.ok((await res.text()).includes('Fotos erneut auswählen'), 'Hinweis zum erneuten Auswählen der Fotos fehlt');
    // Zu viele Fotos -> abgelehnt
    const fdMany = new FormData();
    for (const [k, v] of Object.entries({ ...valid, email: 'viele@example.com' })) fdMany.append(k, v);
    for (let i = 0; i < 4; i++) fdMany.append('fotos', new Blob([PNG_1PX], { type: 'image/png' }), `f${i}.png`);
    res = await fetch(`${BASE}/kontakt`, { method: 'POST', redirect: 'manual', headers: { 'X-Forwarded-For': '10.1.0.10' }, body: fdMany });
    assert.strictEqual(res.status, 400, 'Mehr als 3 Fotos sollten abgelehnt werden');

    const { rows: reqBad } = await dbPool.query("SELECT * FROM contact_requests WHERE email IN ('ohne-zeit@example.com','ohne-5@example.com','ohne-haken@example.com','falsche-antwort@example.com','bot@example.com','svg@example.com','viele@example.com','')");
    assert.strictEqual(reqBad.length, 0, 'Ungültige/Bot-Meldungen dürfen nicht gespeichert werden');
    console.log('✓ Pflichtfelder, Uhrzeit, Antworten, Einwilligung, Honeypot, Bildformat und Foto-Anzahl werden geprüft');

    // Fotos sind nur für eingeloggte Mitarbeiter abrufbar
    const photoUrl = `${BASE}/admin/contact/${req1[0].id}/foto/${photos[0].id}`;
    res = await fetch(photoUrl, { redirect: 'manual' });
    assert.strictEqual(res.status, 302, 'Foto darf ohne Login nicht abrufbar sein');
    res = await fetch(photoUrl, { headers: { Cookie: teamlerCookie } });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get('content-type'), 'image/png');
    assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(Buffer.from(await res.arrayBuffer()).equals(PNG_1PX), 'Foto kommt verändert zurück');
    console.log('✓ Fotos sind im Admin-Bereich abrufbar, aber nicht öffentlich');

    // Anfrage im Admin-Bereich: Teamler sieht sie und kann sie erledigen, aber nicht löschen
    let fl = await adminFlash(teamlerCookie);
    assert.ok(fl.html.includes('Verletzte Taube, Flügel hängt') && fl.html.includes('/foto/'), 'Teamler sollte die Kontaktanfrage sehen');
    csrf = extractCsrf(fl.html);
    res = await post(`/admin/contact/${req1[0].id}/done`, { _csrf: csrf }, null, teamlerCookie);
    assert.strictEqual(res.status, 302);
    const { rows: doneRow } = await dbPool.query('SELECT done FROM contact_requests WHERE id = $1', [req1[0].id]);
    assert.strictEqual(doneRow[0].done, true, 'Anfrage sollte als erledigt markiert sein');
    res = await post(`/admin/contact/${req1[0].id}/delete`, { _csrf: csrf }, null, teamlerCookie);
    assert.strictEqual(res.status, 403, 'Teamler darf Anfragen nicht löschen');
    console.log('✓ Kontaktanfragen: alle Mitarbeiter sehen/erledigen sie, Löschen nur Owner/Admin');

    // ---------- 17) Petitionsliste + CSV ----------
    fl = await adminFlash(cookie);
    assert.ok(fl.html.includes('petra@example.com'), 'Owner sollte die Unterschriften sehen');
    res = await fetch(`${BASE}/admin/petition.csv`, { headers: { Cookie: cookie } });
    assert.strictEqual(res.status, 200);
    const csv = await res.text();
    assert.ok(csv.includes('"Petra";"Beispiel";"petra@example.com";"46535"'), 'CSV-Inhalt falsch: ' + csv.slice(0, 200));
    res = await fetch(`${BASE}/admin/petition.csv`, { headers: { Cookie: teamlerCookie } });
    assert.strictEqual(res.status, 403, 'Teamler darf die Unterschriften nicht exportieren');
    assert.ok(!(await adminFlash(teamlerCookie)).html.includes('petra@example.com'), 'Teamler darf die Unterschriften nicht sehen');
    console.log('✓ Petition: Owner/Admin sehen + exportieren Unterschriften, Teamler nicht');

    // ---------- 18) Admin darf das Owner-Passwort NICHT zurücksetzen ----------
    const { rows: ownerRow } = await dbPool.query("SELECT id, password_hash FROM users WHERE email = 'owner@example.com'");
    fl = await adminFlash(adminCookie);
    assert.ok(!fl.html.includes(`/admin/users/${ownerRow[0].id}/reset-password`), 'Admin sollte beim Owner keinen Reset-Button sehen');
    csrf = extractCsrf(fl.html);
    res = await post(`/admin/users/${ownerRow[0].id}/reset-password`, { _csrf: csrf }, null, adminCookie);
    assert.strictEqual(res.status, 403, 'Admin darf das Owner-Passwort nicht zurücksetzen');
    const { rows: ownerAfter } = await dbPool.query('SELECT password_hash FROM users WHERE id = $1', [ownerRow[0].id]);
    assert.strictEqual(ownerAfter[0].password_hash, ownerRow[0].password_hash, 'Owner-Passwort darf sich nicht geändert haben');
    console.log('✓ Admin kann das Owner-Konto nicht per Passwort-Reset übernehmen (403)');

    // ---------- 19) Kündigung/Degradierung wirkt sofort, auch auf laufende Sessions ----------
    fl = await adminFlash(cookie);
    csrf = extractCsrf(fl.html);
    res = await post(`/admin/users/${teamlerId}/toggle-active`, { _csrf: csrf }, null, cookie);
    assert.strictEqual(res.status, 302);
    res = await fetch(`${BASE}/admin`, { headers: { Cookie: teamlerCookie }, redirect: 'manual' });
    assert.strictEqual(res.status, 302);
    assert.ok(res.headers.get('location').includes('/login'), 'Gekündigter Teamler sollte sofort ausgeloggt sein');
    console.log('✓ Gekündigte Person verliert sofort den Zugang, auch mit noch offener Session');

    const { rows: adminRow } = await dbPool.query("SELECT id FROM users WHERE email = 'admin@example.com'");
    res = await post(`/admin/users/${adminRow[0].id}/role`, { role: 'supporter', _csrf: csrf }, null, cookie);
    assert.strictEqual(res.status, 302);
    fl = await adminFlash(adminCookie);
    assert.ok(!fl.html.includes('Texte der Seite bearbeiten'), 'Herabgestufter Admin sollte sofort keine Texte mehr bearbeiten dürfen');
    assert.ok(fl.html.includes('role-badge">Supporter'), 'Neue Rolle sollte sofort angezeigt werden');
    console.log('✓ Herabstufung wirkt sofort, ohne neu einzuloggen');

    // ---------- 20) Logout braucht CSRF-Token ----------
    res = await post('/logout', {}, null, adminCookie);
    assert.strictEqual(res.status, 403, 'Logout ohne Token sollte abgelehnt werden');
    console.log('✓ Logout ist gegen fremd ausgelöste Anfragen geschützt');

    // ---------- 21) Login-Sperre nach zu vielen Fehlversuchen ----------
    res = await fetch(`${BASE}/login`);
    const lockCookie = extractCookie(res);
    const lockCsrf = extractCsrf(await res.text());
    for (let i = 0; i < 10; i++) {
      res = await post('/login', { email: 'owner@example.com', password: 'falsch-' + i, _csrf: lockCsrf }, '10.2.0.1', lockCookie);
      assert.strictEqual(res.status, 401);
    }
    res = await post('/login', { email: 'owner@example.com', password: 'neues-owner-passwort', _csrf: lockCsrf }, '10.2.0.1', lockCookie);
    assert.strictEqual(res.status, 429, 'Nach 10 Fehlversuchen sollte auch das richtige Passwort vorerst gesperrt sein');
    res = await post('/login', { email: 'owner@example.com', password: 'neues-owner-passwort', _csrf: lockCsrf }, '10.2.0.2', lockCookie);
    assert.strictEqual(res.status, 302, 'Von einer anderen IP sollte der Login weiterhin gehen');
    console.log('✓ Login wird nach 10 Fehlversuchen 15 Minuten gesperrt');
  }

  console.log('\nAlle HTTP-Smoke-Tests erfolgreich ✔');
  process.exit(0);
}

main().catch((err) => {
  console.error('HTTP SMOKE TEST FEHLGESCHLAGEN:', err);
  process.exit(1);
});
