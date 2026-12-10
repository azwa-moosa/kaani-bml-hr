'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL, on_calls INTEGER NOT NULL DEFAULT 0, pass_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS regions(key TEXT PRIMARY KEY, name TEXT NOT NULL, sort INTEGER, note TEXT NOT NULL DEFAULT '', note_by INTEGER, note_at INTEGER);
CREATE TABLE IF NOT EXISTS areas(
  key TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, region TEXT, atoll TEXT, lat REAL, lon REAL, same_as TEXT,
  officer_id INTEGER, priority TEXT NOT NULL DEFAULT 'normal', interval_h INTEGER NOT NULL DEFAULT 2,
  note TEXT NOT NULL DEFAULT '', note_by INTEGER, note_at INTEGER, sort INTEGER);
CREATE TABLE IF NOT EXISTS staff(
  uid TEXT PRIMARY KEY, name TEXT, job_title TEXT, division TEXT, department TEXT, unit TEXT, mobile TEXT,
  region TEXT, area_key TEXT, source TEXT, original_owner TEXT, check_location TEXT, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS focals(
  id INTEGER PRIMARY KEY, area_key TEXT NOT NULL, uid TEXT NOT NULL, backup INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0, confirmed_by INTEGER, confirmed_at INTEGER, caller_id INTEGER,
  reason TEXT, active INTEGER NOT NULL DEFAULT 1, UNIQUE(area_key, uid));
CREATE TABLE IF NOT EXISTS calls(
  id INTEGER PRIMARY KEY, client_id TEXT UNIQUE, at INTEGER NOT NULL, by_id INTEGER NOT NULL, kind TEXT NOT NULL,
  uid TEXT NOT NULL, area_key TEXT, outcome TEXT, situation TEXT, welfare TEXT, note TEXT NOT NULL DEFAULT '',
  void_by INTEGER, void_at INTEGER);
CREATE INDEX IF NOT EXISTS calls_uid ON calls(uid, at);
CREATE TABLE IF NOT EXISTS escalations(
  id INTEGER PRIMARY KEY, area_key TEXT NOT NULL, uid TEXT, source TEXT NOT NULL, level TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  call_id INTEGER, opened_at INTEGER, opened_by INTEGER, updated_at INTEGER, status TEXT NOT NULL DEFAULT 'open',
  handling_by INTEGER, handling_at INTEGER, resolved_by INTEGER, resolved_at INTEGER);
CREATE TABLE IF NOT EXISTS alerts(
  id INTEGER PRIMARY KEY, level TEXT NOT NULL, area TEXT NOT NULL DEFAULT '', atolls TEXT NOT NULL DEFAULT '',
  starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT '', issued_at INTEGER, details TEXT NOT NULL DEFAULT '',
  entered_by TEXT, entered_at INTEGER, updated_by TEXT, updated_at INTEGER, ended_by TEXT, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS tracks(
  id INTEGER PRIMARY KEY, source TEXT, issued TEXT, wind_unit TEXT, estimate INTEGER NOT NULL DEFAULT 0,
  points TEXT NOT NULL, raw TEXT, tz TEXT, radius_unit TEXT, cleared INTEGER NOT NULL DEFAULT 0, entered_by TEXT, entered_at INTEGER);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, by_id INTEGER, type TEXT NOT NULL, ref TEXT, detail TEXT);
CREATE INDEX IF NOT EXISTS events_ref ON events(ref, at);
`;

function open(dataDir) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'kaani.db');
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
  raw.exec(SCHEMA);
  const fix = (a) => a.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
  const cache = new Map();
  const prep = (sql) => { let s = cache.get(sql); if (!s) { s = raw.prepare(sql); cache.set(sql, s); } return s; };
  let depth = 0;
  const db = {
    file,
    run: (sql, ...a) => prep(sql).run(...fix(a)),
    get: (sql, ...a) => prep(sql).get(...fix(a)),
    all: (sql, ...a) => prep(sql).all(...fix(a)),
    tx(fn) {
      if (depth) return fn();
      raw.exec('BEGIN IMMEDIATE'); depth++;
      try { const r = fn(); raw.exec('COMMIT'); return r; }
      catch (e) { raw.exec('ROLLBACK'); throw e; }
      finally { depth--; }
    },
    getMeta: (k) => { const r = prep('SELECT v FROM meta WHERE k=?').get(k); return r ? r.v : null; },
    setMeta: (k, v) => prep('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, String(v)),
    // A consistent copy of the whole database, safe to take while the app is running.
    backupTo(target) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target)) fs.unlinkSync(target);
      raw.exec("VACUUM INTO '" + target.replace(/'/g, "''") + "'");
      return target;
    },
    close: () => raw.close(),
  };
  return db;
}

// ----- passwords and sessions -----
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return 'scrypt$16384$' + salt.toString('hex') + '$' + h.toString('hex');
}
function verifyPassword(pw, stored) {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'scrypt') return false;
  const salt = Buffer.from(parts[2], 'hex');
  const want = Buffer.from(parts[3], 'hex');
  const got = crypto.scryptSync(String(pw), salt, want.length, { N: parseInt(parts[1], 10), r: 8, p: 1 });
  return crypto.timingSafeEqual(got, want);
}
function tokenHash(secret, token) { return crypto.createHmac('sha256', secret).update(token).digest('hex'); }
function newToken() { return crypto.randomBytes(32).toString('hex'); }

module.exports = { open, hashPassword, verifyPassword, tokenHash, newToken };
