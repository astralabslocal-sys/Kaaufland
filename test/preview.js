// Lokale Vorschau OHNE echte Datenbank: startet die Website mit einer
// Datenbank im Arbeitsspeicher (pg-mem). Alles, was man hier einträgt, ist
// nach dem Beenden (Strg+C) wieder weg. Nicht für den Produktivbetrieb.
//
//   npm install --no-save pg-mem   (einmalig)
//   node test/preview.js
//   -> http://localhost:5590   Team-Login: owner@vorschau.de / vorschau123
'use strict';

const PORT = process.env.PORT || 5590;
process.env.DATABASE_URL = 'postgres://fake:fake@localhost:5432/fake';
process.env.SESSION_SECRET = 'nur-fuer-die-lokale-vorschau';
process.env.PORT = String(PORT);
process.env.NODE_ENV = 'development';
process.env.OWNER_EMAIL = 'owner@vorschau.de';
process.env.OWNER_PASSWORD = 'vorschau123';
process.env.OWNER_NAME = 'Vorschau Owner';
delete process.env.ADMIN_EMAIL;
delete process.env.GMAIL_USER;
delete process.env.GMAIL_APP_PASSWORD;

const { newDb } = require('pg-mem');
const mem = newDb({ autoCreateForeignKeyIndices: true });
mem.public.registerFunction({ name: 'now', returns: 'timestamptz', implementation: () => new Date() });
const pgPath = require.resolve('pg');
require.cache[pgPath] = { id: pgPath, filename: pgPath, loaded: true, exports: mem.adapters.createPg() };
// connect-pg-simple versteht pg-mem nicht -> einfacher Speicher-Session-Store
const cpsPath = require.resolve('connect-pg-simple');
require.cache[cpsPath] = {
  id: cpsPath, filename: cpsPath, loaded: true,
  exports: (sessionLib) => class extends sessionLib.MemoryStore {},
};

require('../server');

// Damit man nicht als Erstes das Passwort ändern muss.
setTimeout(async () => {
  const { pool } = require('../db');
  await pool.query("UPDATE users SET must_change_password = false WHERE email = 'owner@vorschau.de'");
  console.log(`\nVorschau läuft: http://localhost:${PORT}`);
  console.log('Team-Login: owner@vorschau.de / vorschau123   (Beenden mit Strg+C)\n');
}, 1500);
