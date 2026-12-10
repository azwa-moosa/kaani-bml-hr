'use strict';
// Cyclone Kaani staff check. One Node.js process, one SQLite file, no packages to install.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 13)) {
  console.error('This app needs Node.js 22.13 or newer (you have ' + process.versions.node + '). Install a newer Node.js or use the Dockerfile.');
  process.exit(1);
}

const dbm = require('./src/db');
const importer = require('./src/importer');
const stateMod = require('./src/state');
const S = require('./public/shared.js');
const gazetteer = () => JSON.parse(fs.readFileSync(path.join(__dirname, 'src', 'islands.json'), 'utf8'));

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const ROLE_RANK = { viewer: 1, caller: 2, admin: 3 };
const LEVELS = ['white', 'yellow', 'orange', 'red'];
const PRIORITIES = ['normal', 'watch', 'high'];
const SITUATIONS = ['fine', 'watching', 'help', 'urgent'];
const WELFARE = ['safe', 'affected', 'help', 'urgent'];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.csv': 'text/csv; charset=utf-8' };

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (msg) => new HttpError(400, msg);
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max || 500);

function createApp(opts) {
  opts = opts || {};
  const demo = !!opts.demo;
  const dataDir = path.resolve(opts.dataDir || process.env.DATA_DIR || (demo ? 'data-demo' : 'data'));
  const db = dbm.open(dataDir);
  let clock = opts.now || (() => Date.now());
  const now = () => clock();
  const log = opts.quiet ? () => {} : (...a) => console.log(...a);

  // ----- settings -----
  let secret = opts.sessionSecret || process.env.SESSION_SECRET;
  if (!secret) {
    secret = db.getMeta('session_secret');
    if (!secret) { secret = crypto.randomBytes(32).toString('hex'); db.setMeta('session_secret', secret); }
  }
  const tileUrl = opts.tileUrl !== undefined ? opts.tileUrl : (process.env.TILE_URL !== undefined ? process.env.TILE_URL : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png');
  const tileAttribution = process.env.TILE_ATTRIBUTION || '&copy; OpenStreetMap contributors';
  const forceSecure = process.env.COOKIE_SECURE === '1';
  let tileOrigin = '';
  try { if (tileUrl) { const u = new URL(tileUrl.replace(/\{s\}\./, '').replace(/[{}]/g, '')); tileOrigin = u.protocol + '//' + (tileUrl.includes('{s}') ? '*.' : '') + u.host; } } catch (e) { /* ignore */ }

  // ----- first run -----
  if (!db.get('SELECT id FROM users LIMIT 1')) {
    const username = (opts.adminUsername || process.env.ADMIN_USERNAME || 'admin').toLowerCase();
    let pw = opts.adminPassword || process.env.ADMIN_PASSWORD;
    let generated = false;
    if (!pw) { pw = crypto.randomBytes(9).toString('base64url'); generated = true; }
    db.run('INSERT INTO users(username,name,role,on_calls,pass_hash,active,created_at) VALUES(?,?,?,0,?,1,?)', username, 'Admin', 'admin', dbm.hashPassword(pw), now());
    log('First run: created the admin login "' + username + '".');
    if (generated) log('  No ADMIN_PASSWORD was set, so one was made up: ' + pw + '\n  Write it down now. It is not shown again.');
  }
  if (!db.getMeta('seeded_alert')) {
    // The one warning HR supplied. Typed in, not a live feed. Times are Maldives time (UTC+5).
    db.run(`INSERT INTO alerts(level,area,atolls,starts_at,ends_at,source,issued_at,details,entered_by,entered_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
      'red', 'Meemu to Laamu (M, Dh, Th, L)', 'M,Dh,Th,L',
      Date.UTC(2026, 11, 10, 14, 45), Date.UTC(2026, 11, 10, 21, 0), 'Maldives Meteorological Service', Date.UTC(2026, 11, 10, 14, 27),
      'Torrential rain, thunderstorms and flooding. Strong winds of 42 mph with gusts of 70 mph. Very rough seas and storm surge.',
      'App set-up (from the warning HR supplied)', now());
    db.setMeta('seeded_alert', '1');
  }

  // ----- shared state cache -----
  let version = 1;
  let cache = { v: 0, full: null, viewer: null };
  const bump = () => { version++; };
  function core(forViewer) {
    if (cache.v !== version) cache = { v: version, full: null, viewer: null };
    const k = forViewer ? 'viewer' : 'full';
    if (!cache[k]) cache[k] = stateMod.build(db, forViewer);
    return cache[k];
  }
  const event = (user, type, ref, detail) => db.run('INSERT INTO events(at,by_id,type,ref,detail) VALUES(?,?,?,?,?)', now(), user ? user.id : null, type, ref, JSON.stringify(detail || {}));
  const userName = (id) => { const u = id ? db.get('SELECT name FROM users WHERE id=?', id) : null; return u ? u.name : 'nobody'; };

  // ----- sessions -----
  function sessionUser(req) {
    const m = /(?:^|;\s*)sid=([a-f0-9]{64})/.exec(req.headers.cookie || '');
    if (!m) return null;
    const row = db.get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND u.active=1', dbm.tokenHash(secret, m[1]), Date.now());
    if (row) row._token = m[1];
    return row || null;
  }
  const cookie = (req, value, maxAge) => 'sid=' + value + '; HttpOnly; Path=/; SameSite=Strict; Max-Age=' + maxAge +
    (forceSecure || req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '');
  const fails = new Map();

  // ----- storm track parsing: only what the admin types or pastes, nothing made up -----
  function parseTrack(b) {
    const offsets = { utc: 0, mvt: 5 * S.HOUR, ist: 5.5 * S.HOUR };
    const off = offsets[b.tz] != null ? offsets[b.tz] : offsets.utc;
    const rUnit = b.radius_unit === 'km' ? 1 : S.KM_PER_NM;
    const errors = [], points = [];
    const coord = (txt, pos, neg, max) => {
      const m = /^(-?\d+(?:\.\d+)?)\s*°?\s*([NSEW])?$/i.exec(String(txt || '').trim());
      if (!m) return null;
      let v = parseFloat(m[1]);
      if (m[2] && m[2].toUpperCase() === neg) v = -v;
      else if (m[2] && m[2].toUpperCase() !== pos) return null;
      return Math.abs(v) <= max ? v : null;
    };
    const time = (txt) => {
      txt = String(txt || '').trim();
      let m = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ]+(\d{1,2}):?(\d{2})$/.exec(txt);
      if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - off;
      m = /^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})[ /]+(\d{1,2}):?(\d{2})$/.exec(txt);
      if (m) return Date.UTC(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2] - 1, +m[1], +m[4], +m[5]) - off;
      return null;
    };
    String(b.text || '').split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      const c = line.split(/\s*[,;\t|]\s*/).map((x) => x.trim());
      if (!/^\d/.test(c[0])) return; // heading line
      const t = time(c[0]), lat = coord(c[1], 'N', 'S', 90), lon = coord(c[2], 'E', 'W', 180), wind = parseFloat(c[4]);
      const where = 'Line ' + (i + 1) + ': ';
      if (t == null || isNaN(t)) return errors.push(where + 'time "' + c[0] + '" not understood. Use 2026-12-11 03:00 or 11.12.26/0300.');
      if (lat == null) return errors.push(where + 'latitude "' + (c[1] || '') + '" not understood.');
      if (lon == null) return errors.push(where + 'longitude "' + (c[2] || '') + '" not understood.');
      if (!isFinite(wind) || wind < 0 || wind > 300) return errors.push(where + 'wind speed "' + (c[4] || '') + '" not understood.');
      const p = { t, lat, lon, cls: str(c[3], 60), wind, radii: null };
      const radii = {};
      [34, 50, 64].forEach((thr, k) => { const v = parseFloat(c[5 + k]); if (isFinite(v) && v > 0) radii[thr] = Math.round(v * rUnit * 10) / 10; });
      if (Object.keys(radii).length) p.radii = radii;
      points.push(p);
    });
    points.sort((a, b2) => a.t - b2.t);
    for (let i = 1; i < points.length; i++) if (points[i].t === points[i - 1].t) errors.push('Two lines have the same time (' + S.fmtFull(points[i].t) + ' Maldives time).');
    if (!errors.length && points.length < 2) errors.push('Enter at least two forecast points.');
    return { points, errors };
  }

  // ----- API -----
  const routes = new Map();
  const route = (method, p, role, fn) => routes.set(method + ' ' + p, { role, fn });
  const plans = new Map();

  route('POST', '/api/login', null, (req, b) => {
    const username = str(b.username, 60).toLowerCase();
    const key = username + '|' + (req.socket.remoteAddress || '');
    const f = fails.get(key);
    if (f && f.n >= 5 && Date.now() - f.at < 60000) throw new HttpError(429, 'Too many wrong passwords. Wait a minute and try again.');
    const u = db.get('SELECT * FROM users WHERE username=? AND active=1', username);
    if (!u || !u.pass_hash || !dbm.verifyPassword(b.password || '', u.pass_hash)) {
      fails.set(key, { n: (f && Date.now() - f.at < 60000 ? f.n : 0) + 1, at: Date.now() });
      throw new HttpError(401, 'Wrong username or password.');
    }
    fails.delete(key);
    const token = dbm.newToken();
    db.run('DELETE FROM sessions WHERE expires_at<?', Date.now());
    db.run('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)', dbm.tokenHash(secret, token), u.id, Date.now() + 7 * 24 * S.HOUR);
    return { ok: true, _headers: { 'Set-Cookie': cookie(req, token, 7 * 24 * 3600) } };
  });
  route('POST', '/api/logout', 'viewer', (req, b, user) => {
    db.run('DELETE FROM sessions WHERE token_hash=?', dbm.tokenHash(secret, user._token));
    return { ok: true, _headers: { 'Set-Cookie': cookie(req, 'x', 0) } };
  });
  route('POST', '/api/password', 'viewer', (req, b, user) => {
    if (!dbm.verifyPassword(b.current || '', user.pass_hash)) throw bad('Your current password is not right.');
    if (String(b.next || '').length < 8) throw bad('Use at least 8 characters.');
    db.run('UPDATE users SET pass_hash=? WHERE id=?', dbm.hashPassword(b.next), user.id);
    return { ok: true };
  });

  route('GET', '/api/state', 'viewer', (req, b, user, q) => {
    const head = { v: version, now: now() };
    if (Number(q.get('v')) === version) return head;
    return Object.assign(head, {
      me: { id: user.id, name: user.name, role: user.role, on_calls: !!user.on_calls, username: user.username },
      config: { demo, tileUrl, tileAttribution, atolls: gazetteer().atolls, metUrl: 'https://website.app.meteorology.gov.mv/' },
    }, core(user.role === 'viewer'));
  });

  // Record a focal-point call. Every attempt is its own row; nothing is overwritten.
  route('POST', '/api/call', 'caller', (req, b, user) => {
    const f = db.get('SELECT * FROM focals WHERE area_key=? AND uid=? AND active=1', str(b.area_key, 80), str(b.uid, 20));
    if (!f) throw bad('That focal point is no longer on the list. Refresh and try again.');
    if (!['reached', 'noanswer'].includes(b.outcome)) throw bad('Choose Reached or No answer.');
    const situation = b.outcome === 'reached' && b.situation ? b.situation : null;
    if (situation && !SITUATIONS.includes(situation)) throw bad('Unknown situation.');
    const note = str(b.note, 500);
    const cid = str(b.client_id, 80) || null;
    if (cid && db.get('SELECT id FROM calls WHERE client_id=?', cid)) return { ok: true, duplicate: true };
    db.tx(() => {
      const at = now();
      const id = Number(db.run('INSERT INTO calls(client_id,at,by_id,kind,uid,area_key,outcome,situation,note) VALUES(?,?,?,?,?,?,?,?,?)', cid, at, user.id, 'focal', f.uid, f.area_key, b.outcome, situation, note).lastInsertRowid);
      if (situation === 'help' || situation === 'urgent') {
        const open = db.get("SELECT * FROM escalations WHERE area_key=? AND source='focal' AND status!='resolved'", f.area_key);
        if (open) db.run('UPDATE escalations SET level=?, note=CASE WHEN ?<>\'\' THEN ? ELSE note END, updated_at=?, call_id=? WHERE id=?', situation, note, note, at, id, open.id);
        else db.run("INSERT INTO escalations(area_key,uid,source,level,note,call_id,opened_at,opened_by,updated_at,status) VALUES(?,?,'focal',?,?,?,?,?,?,'open')", f.area_key, f.uid, situation, note, id, at, user.id, at);
      }
    });
    bump();
    return { ok: true };
  });

  // Staff call list: contact and welfare are separate facts, each kept as its own entry.
  route('POST', '/api/staff-update', 'caller', (req, b, user) => {
    const s = db.get('SELECT * FROM staff WHERE uid=? AND active=1', str(b.uid, 20));
    if (!s) throw bad('That person is no longer on the list.');
    const contact = b.contact || null, welfare = b.welfare || null, note = str(b.note, 500);
    if (contact && !['reached', 'noanswer'].includes(contact)) throw bad('Unknown contact result.');
    if (welfare && !WELFARE.includes(welfare)) throw bad('Unknown welfare status.');
    if (!contact && !welfare && !note) throw bad('Nothing to save.');
    const cid = str(b.client_id, 80) || null;
    if (cid && db.get('SELECT id FROM calls WHERE client_id=?', cid)) return { ok: true, duplicate: true };
    db.tx(() => {
      const at = now();
      const id = Number(db.run('INSERT INTO calls(client_id,at,by_id,kind,uid,area_key,outcome,welfare,note) VALUES(?,?,?,?,?,?,?,?,?)', cid, at, user.id, 'staff', s.uid, s.area_key, contact, welfare, note).lastInsertRowid);
      if (welfare === 'help' || welfare === 'urgent') {
        const open = db.get("SELECT * FROM escalations WHERE uid=? AND source='staff' AND status!='resolved'", s.uid);
        if (open) db.run('UPDATE escalations SET level=?, note=CASE WHEN ?<>\'\' THEN ? ELSE note END, updated_at=?, call_id=? WHERE id=?', welfare, note, note, at, id, open.id);
        else {
          // a note typed for this person in the last few minutes belongs with the new item
          const recent = note ? null : db.get("SELECT note FROM calls WHERE uid=? AND kind='staff' AND note<>'' AND void_at IS NULL AND at>? ORDER BY at DESC, id DESC LIMIT 1", s.uid, at - 5 * 60000);
          db.run("INSERT INTO escalations(area_key,uid,source,level,note,call_id,opened_at,opened_by,updated_at,status) VALUES(?,?,'staff',?,?,?,?,?,?,'open')", s.area_key, s.uid, welfare, note || (recent ? recent.note : ''), id, at, user.id, at);
        }
      } else if (note) {
        db.run("UPDATE escalations SET note=?, updated_at=? WHERE uid=? AND source='staff' AND status!='resolved'", note, at, s.uid);
      }
    });
    bump();
    return { ok: true };
  });

  // A mis-tap is struck through, not deleted, so the history stays complete.
  route('POST', '/api/call/void', 'caller', (req, b, user) => {
    const c = db.get('SELECT * FROM calls WHERE id=?', Number(b.id));
    if (!c) throw bad('Entry not found.');
    if (c.by_id !== user.id && user.role !== 'admin') throw new HttpError(403, 'Only the person who recorded it, or an admin, can mark it as a mistake.');
    if (!c.void_at) {
      db.tx(() => {
        db.run('UPDATE calls SET void_by=?, void_at=? WHERE id=?', user.id, now(), c.id);
        db.run("UPDATE escalations SET status='resolved', resolved_by=?, resolved_at=?, note=note||' (entry marked as a mistake)' WHERE call_id=? AND status='open'", user.id, now(), c.id);
      });
      bump();
    }
    return { ok: true };
  });

  route('POST', '/api/escalation', 'caller', (req, b, user) => {
    const e = db.get('SELECT * FROM escalations WHERE id=?', Number(b.id));
    if (!e) throw bad('Item not found.');
    if (b.status === 'handling') db.run("UPDATE escalations SET status='handling', handling_by=?, handling_at=? WHERE id=?", user.id, now(), e.id);
    else if (b.status === 'resolved') db.run("UPDATE escalations SET status='resolved', resolved_by=?, resolved_at=? WHERE id=?", user.id, now(), e.id);
    else if (b.status === 'open') db.run("UPDATE escalations SET status='open', handling_by=NULL, handling_at=NULL, resolved_by=NULL, resolved_at=NULL WHERE id=?", e.id);
    else throw bad('Unknown status.');
    event(user, 'escalation.' + b.status, e.area_key, { id: e.id });
    bump();
    return { ok: true };
  });

  // Island or group settings: hand over to a colleague, HR priority, clock, note.
  route('POST', '/api/area', 'caller', (req, b, user) => {
    const a = db.get('SELECT * FROM areas WHERE key=?', str(b.key, 80));
    if (!a) throw bad('Island not found.');
    db.tx(() => {
      if (b.officer_id !== undefined) {
        const to = b.officer_id ? db.get('SELECT id FROM users WHERE id=? AND active=1 AND on_calls=1', Number(b.officer_id)) : null;
        if (b.officer_id && !to) throw bad('That person is not on the call team.');
        const toId = to ? to.id : null;
        if (toId !== a.officer_id) {
          db.run('UPDATE areas SET officer_id=? WHERE key=?', toId, a.key);
          event(user, 'area.handover', a.key, { from: userName(a.officer_id), to: userName(toId) });
        }
      }
      if (b.priority !== undefined) {
        if (!PRIORITIES.includes(b.priority)) throw bad('Unknown priority.');
        if (b.priority !== a.priority) { db.run('UPDATE areas SET priority=? WHERE key=?', b.priority, a.key); event(user, 'area.priority', a.key, { from: a.priority, to: b.priority }); }
      }
      if (b.interval_h !== undefined) {
        const h = Number(b.interval_h);
        if (![0, 1, 2, 4].includes(h)) throw bad('The clock can be 1, 2 or 4 hours, or off.');
        if (h !== a.interval_h) { db.run('UPDATE areas SET interval_h=? WHERE key=?', h, a.key); event(user, 'area.clock', a.key, { from: a.interval_h, to: h }); }
      }
      if (b.note !== undefined) {
        const note = str(b.note, 500);
        if (note !== a.note) { db.run('UPDATE areas SET note=?, note_by=?, note_at=? WHERE key=?', note, user.id, now(), a.key); event(user, 'area.note', a.key, { from: a.note, to: note }); }
      }
    });
    bump();
    return { ok: true };
  });

  route('POST', '/api/region', 'caller', (req, b, user) => {
    const r = db.get('SELECT * FROM regions WHERE key=?', str(b.key, 80));
    if (!r) throw bad('Region not found.');
    const note = str(b.note, 500);
    if (note !== r.note) { db.run('UPDATE regions SET note=?, note_by=?, note_at=? WHERE key=?', note, user.id, now(), r.key); event(user, 'region.note', 'region:' + r.key, { from: r.note, to: note }); }
    bump();
    return { ok: true };
  });

  // Focal points: confirm, hand one call to a colleague, swap, add a second, make backup, remove.
  route('POST', '/api/focal', 'caller', (req, b, user) => {
    const byId = () => { const f = db.get('SELECT * FROM focals WHERE id=? AND active=1', Number(b.id)); if (!f) throw bad('Focal point not found. Refresh and try again.'); return f; };
    const add = (areaKey, uid, backup) => {
      if (!db.get('SELECT key FROM areas WHERE key=?', areaKey)) throw bad('Island not found.');
      if (!db.get('SELECT uid FROM staff WHERE uid=? AND active=1', uid)) throw bad('That person is not on the staff list.');
      const ex = db.get('SELECT * FROM focals WHERE area_key=? AND uid=?', areaKey, uid);
      const reason = 'Chosen by ' + user.name;
      if (ex) db.run('UPDATE focals SET active=1, backup=?, confirmed=1, confirmed_by=?, confirmed_at=?, reason=? WHERE id=?', backup ? 1 : 0, user.id, now(), reason, ex.id);
      else db.run('INSERT INTO focals(area_key,uid,backup,confirmed,confirmed_by,confirmed_at,reason,active) VALUES(?,?,?,1,?,?,?,1)', areaKey, uid, backup ? 1 : 0, user.id, now(), reason);
      event(user, 'focal.add', areaKey, { uid });
    };
    db.tx(() => {
      if (b.action === 'add') add(str(b.area_key, 80), str(b.uid, 20), !!b.backup);
      else {
        const f = byId();
        if (b.action === 'confirm') db.run('UPDATE focals SET confirmed=?, confirmed_by=?, confirmed_at=? WHERE id=?', b.confirmed === false ? 0 : 1, user.id, now(), f.id);
        else if (b.action === 'backup') db.run('UPDATE focals SET backup=? WHERE id=?', b.backup ? 1 : 0, f.id);
        else if (b.action === 'remove') { db.run('UPDATE focals SET active=0 WHERE id=?', f.id); event(user, 'focal.remove', f.area_key, { uid: f.uid }); }
        else if (b.action === 'swap') {
          const uid = str(b.uid, 20);
          if (uid === f.uid) throw bad('That is the same person.');
          add(f.area_key, uid, !!f.backup);
          db.run('UPDATE focals SET active=0 WHERE id=?', f.id);
          event(user, 'focal.swap', f.area_key, { from: f.uid, to: uid });
        } else if (b.action === 'caller') {
          const to = b.caller_id ? db.get('SELECT id FROM users WHERE id=? AND active=1 AND on_calls=1', Number(b.caller_id)) : null;
          if (b.caller_id && !to) throw bad('That person is not on the call team.');
          const area = db.get('SELECT officer_id FROM areas WHERE key=?', f.area_key);
          const before = f.caller_id || area.officer_id;
          const toId = to && to.id !== area.officer_id ? to.id : null; // back to the island's own officer clears the override
          db.run('UPDATE focals SET caller_id=? WHERE id=?', toId, f.id);
          event(user, 'focal.handover', f.area_key, { uid: f.uid, from: userName(before), to: userName(to ? to.id : area.officer_id) });
        } else throw bad('Unknown action.');
      }
    });
    bump();
    return { ok: true };
  });

  route('GET', '/api/calls.csv', 'viewer', (req, b, user) => ({
    _raw: stateMod.callsCsv(db, user.role === 'viewer'),
    _headers: { 'Content-Type': MIME['.csv'], 'Content-Disposition': 'attachment; filename="kaani-call-log.csv"' },
  }));

  // ----- admin -----
  route('GET', '/api/admin/users', 'admin', () => ({
    users: db.all('SELECT id, username, name, role, on_calls, active, pass_hash IS NOT NULL AS has_password FROM users ORDER BY active DESC, name COLLATE NOCASE'),
  }));
  route('POST', '/api/admin/user', 'admin', (req, b, user) => {
    const name = str(b.name, 60), username = str(b.username, 40).toLowerCase(), role = b.role;
    if (!name) throw bad('Give the person a name.');
    if (!/^[a-z0-9._-]{2,40}$/.test(username)) throw bad('Username: 2 to 40 letters, digits, dot, dash or underscore.');
    if (!ROLE_RANK[role]) throw bad('Choose a role.');
    if (b.password && String(b.password).length < 8) throw bad('Passwords need at least 8 characters.');
    const onCalls = role === 'viewer' ? 0 : b.on_calls ? 1 : 0;
    const active = b.active === false ? 0 : 1;
    const clash = db.get('SELECT id FROM users WHERE username=? AND id<>?', username, Number(b.id) || 0);
    if (clash) throw bad('That username is taken.');
    db.tx(() => {
      if (b.id) {
        const u = db.get('SELECT * FROM users WHERE id=?', Number(b.id));
        if (!u) throw bad('Login not found.');
        if (u.role === 'admin' && (role !== 'admin' || !active)) {
          const others = db.get("SELECT COUNT(*) AS n FROM users WHERE role='admin' AND active=1 AND pass_hash IS NOT NULL AND id<>?", u.id).n;
          if (!others) throw bad('This is the only admin login. Make another admin first.');
        }
        db.run('UPDATE users SET username=?, name=?, role=?, on_calls=?, active=? WHERE id=?', username, name, role, onCalls, active, u.id);
        if (b.password) db.run('UPDATE users SET pass_hash=? WHERE id=?', dbm.hashPassword(b.password), u.id);
        if (!active || b.password) db.run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', u.id, dbm.tokenHash(secret, user._token));
      } else {
        if (!b.password) throw bad('Set a password for the new login.');
        db.run('INSERT INTO users(username,name,role,on_calls,pass_hash,active,created_at) VALUES(?,?,?,?,?,?,?)', username, name, role, onCalls, dbm.hashPassword(b.password), active, now());
      }
      event(user, 'user.save', null, { username, role });
    });
    bump();
    return { ok: true };
  });

  route('POST', '/api/admin/alert', 'admin', (req, b, user) => {
    if (b.end) {
      const a = db.get('SELECT * FROM alerts WHERE id=?', Number(b.id));
      if (!a) throw bad('Alert not found.');
      const t = now();
      db.run('UPDATE alerts SET ends_at=?, ended_by=?, ended_at=? WHERE id=?', Math.min(a.ends_at, t), user.name, t, a.id);
      event(user, 'alert.end', 'alert:' + a.id, {});
      bump();
      return { ok: true };
    }
    if (!LEVELS.includes(b.level)) throw bad('Choose White, Yellow, Orange or Red.');
    const starts = Number(b.starts_at), ends = Number(b.ends_at);
    if (!isFinite(starts) || !isFinite(ends) || !starts || !ends) throw bad('Enter the start and end times.');
    if (ends <= starts) throw bad('The end time must be after the start time.');
    const known = gazetteer().atolls;
    const atolls = (Array.isArray(b.atolls) ? b.atolls : []).filter((c) => known[c]);
    const vals = [b.level, str(b.area, 200), atolls.join(','), starts, ends, str(b.source, 200), Number(b.issued_at) || null, str(b.details, 1000)];
    if (!vals[1] && !atolls.length) throw bad('Say which area the alert covers.');
    if (!vals[5]) throw bad('Say where the alert came from (the source).');
    if (b.id) {
      db.run('UPDATE alerts SET level=?, area=?, atolls=?, starts_at=?, ends_at=?, source=?, issued_at=?, details=?, updated_by=?, updated_at=?, ended_by=NULL, ended_at=NULL WHERE id=?', ...vals, user.name, now(), Number(b.id));
      event(user, 'alert.edit', 'alert:' + b.id, { level: b.level, ends_at: ends });
    } else {
      const id = db.run('INSERT INTO alerts(level,area,atolls,starts_at,ends_at,source,issued_at,details,entered_by,entered_at) VALUES(?,?,?,?,?,?,?,?,?,?)', ...vals, user.name, now()).lastInsertRowid;
      event(user, 'alert.add', 'alert:' + id, { level: b.level });
    }
    bump();
    return { ok: true };
  });

  route('POST', '/api/admin/track', 'admin', (req, b, user) => {
    if (b.clear) {
      db.run("INSERT INTO tracks(points,cleared,entered_by,entered_at) VALUES('[]',1,?,?)", user.name, now());
      event(user, 'track.clear', null, {});
      bump();
      return { ok: true };
    }
    const parsed = parseTrack(b);
    if (b.dry || parsed.errors.length) return { ok: !parsed.errors.length, errors: parsed.errors, points: parsed.points };
    if (!str(b.source, 200)) throw bad('Say which bulletin this track comes from (the source).');
    if (!['kt', 'kmh', 'mph'].includes(b.wind_unit)) throw bad('Choose the wind speed unit.');
    db.run('INSERT INTO tracks(source,issued,wind_unit,estimate,points,raw,tz,radius_unit,cleared,entered_by,entered_at) VALUES(?,?,?,?,?,?,?,?,0,?,?)',
      str(b.source, 200), str(b.issued, 100), b.wind_unit, b.estimate ? 1 : 0, JSON.stringify(parsed.points), str(b.text, 20000), str(b.tz, 10), b.radius_unit === 'km' ? 'km' : 'nm', user.name, now());
    event(user, 'track.save', null, { points: parsed.points.length });
    bump();
    return { ok: true, points: parsed.points };
  });

  route('POST', '/api/admin/import/preview', 'admin', (req, b, user) => {
    if (!b.callList || !b.master) throw bad('Choose both workbooks first.');
    let plan;
    try {
      plan = importer.analyse(db, gazetteer(), { callList: Buffer.from(b.callList, 'base64'), master: Buffer.from(b.master, 'base64'), allocation: b.allocation || '' });
    } catch (e) { throw bad(e.message); }
    const token = crypto.randomBytes(12).toString('hex');
    plans.clear();
    plans.set(token, plan);
    const pub = Object.assign({}, plan, { token });
    delete pub._apply;
    return pub;
  });
  route('POST', '/api/admin/import/apply', 'admin', (req, b, user) => {
    const plan = plans.get(b.token);
    if (!plan) throw bad('That preview has expired. Upload the workbooks again.');
    try { db.backupTo(path.join(dataDir, 'backups', 'before-import-' + Date.now() + '.db')); } catch (e) { /* first import on an empty database */ }
    importer.apply(db, plan, user, now());
    plans.clear();
    bump();
    return { ok: true, counts: plan.counts };
  });
  route('GET', '/api/admin/backup', 'admin', () => {
    const file = db.backupTo(path.join(dataDir, 'backups', 'download.db'));
    const buf = fs.readFileSync(file);
    fs.unlinkSync(file);
    return { _raw: buf, _headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="kaani-backup-' + new Date(Date.now() + S.MVT).toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.db"' } };
  });

  // ----- HTTP plumbing -----
  const publicDir = path.join(__dirname, 'public');
  const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" + (tileOrigin ? ' ' + tileOrigin : '') + "; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  function send(res, status, body, headers) {
    const h = Object.assign({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }, headers || {});
    res.writeHead(status, h);
    res.end(body);
  }
  const json = (res, status, obj, headers) => send(res, status, JSON.stringify(obj), Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers || {}));

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let size = 0;
      req.on('data', (c) => { size += c.length; if (size > 16 * 1024 * 1024) { reject(new HttpError(413, 'That upload is too large.')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => {
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(bad('The request could not be read.')); }
      });
      req.on('error', reject);
    });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    if (p.startsWith('/api/')) {
      const r = routes.get(req.method + ' ' + p);
      if (!r) return json(res, 404, { error: 'Not found.' });
      try {
        if (req.method !== 'GET') {
          const origin = req.headers.origin;
          if (origin) { let host = ''; try { host = new URL(origin).host; } catch (e) { /* ignore */ } if (host !== req.headers.host) throw new HttpError(403, 'Cross-site request refused.'); }
          if (!/^application\/json/.test(req.headers['content-type'] || '')) throw bad('Send JSON.');
        }
        let user = null;
        if (r.role) {
          user = sessionUser(req);
          if (!user) throw new HttpError(401, 'Please sign in.');
          if (ROLE_RANK[user.role] < ROLE_RANK[r.role]) throw new HttpError(403, 'Your login is not allowed to do that.');
        }
        const body = req.method === 'GET' ? {} : await readBody(req);
        const out = r.fn(req, body, user, url.searchParams) || {};
        const headers = out._headers || {};
        if (out._raw !== undefined) return send(res, 200, out._raw, headers);
        delete out._headers;
        return json(res, 200, out, headers);
      } catch (e) {
        if (!(e instanceof HttpError)) console.error(e);
        return json(res, e.status || 500, { error: e.status ? e.message : 'Something went wrong on the server. Nothing was saved.' });
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    if (p === '/favicon.ico') return send(res, 204, '');
    let rel = decodeURIComponent(p);
    if (rel === '/') rel = '/index.html';
    const file = path.normalize(path.join(publicDir, rel));
    if (!file.startsWith(publicDir + path.sep)) return send(res, 403, 'Forbidden');
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'Not found');
      send(res, 200, buf, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': rel.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache', 'Content-Security-Policy': csp });
    });
  }

  const server = http.createServer((req, res) => { handle(req, res).catch((e) => { console.error(e); try { json(res, 500, { error: 'Server error.' }); } catch (e2) { /* ignore */ } }); });

  // Hourly safety copy of the database, newest 24 kept.
  let timer = null;
  function autoBackup() {
    try {
      const dir = path.join(dataDir, 'backups');
      db.backupTo(path.join(dir, 'auto-' + new Date(Date.now() + S.MVT).toISOString().slice(0, 13).replace('T', '-') + '00.db'));
      const old = fs.readdirSync(dir).filter((f) => f.startsWith('auto-')).sort().reverse().slice(24);
      for (const f of old) fs.unlinkSync(path.join(dir, f));
    } catch (e) { console.error('Automatic backup failed:', e.message); }
  }

  return {
    db, server, dataDir, demo,
    bump, parseTrack,
    setClock: (fn) => { clock = fn; bump(); },
    listen(port, host) {
      return new Promise((resolve) => server.listen(port, host || '0.0.0.0', () => {
        if (!opts.noBackups) { timer = setInterval(autoBackup, S.HOUR); timer.unref(); }
        resolve(server.address().port);
      }));
    },
    close() { if (timer) clearInterval(timer); return new Promise((resolve) => server.close(() => { db.close(); resolve(); })); },
    importFiles(files, userId) {
      const plan = importer.analyse(db, gazetteer(), files);
      importer.apply(db, plan, { id: userId || null }, now());
      bump();
      return plan;
    },
  };
}

// Demo mode: made-up people in a separate folder, so real data never mixes with it.
function seedDemo(app) {
  const { db } = app;
  if (db.get('SELECT uid FROM staff LIMIT 1')) return;
  const dir = path.join(__dirname, 'sample');
  app.importFiles({
    callList: fs.readFileSync(path.join(dir, 'Sample regional call list.xlsx')),
    master: fs.readFileSync(path.join(dir, 'Sample employee master.xlsx')),
    allocation: fs.readFileSync(path.join(dir, 'Sample starting allocation.csv'), 'utf8'),
  });
  const first = db.get("SELECT id FROM users WHERE role='caller' ORDER BY name LIMIT 1");
  if (first) db.run('UPDATE users SET username=?, pass_hash=? WHERE id=?', 'caller', dbm.hashPassword('demo-caller-1'), first.id);
  const second = db.get("SELECT id FROM users WHERE role='caller' AND id<>? ORDER BY name LIMIT 1", first ? first.id : 0);
  if (second) db.run('UPDATE users SET username=?, pass_hash=? WHERE id=?', 'caller2', dbm.hashPassword('demo-caller-2'), second.id);
  db.run("INSERT OR IGNORE INTO users(username,name,role,on_calls,pass_hash,active,created_at) VALUES('viewer','Demo viewer','viewer',0,?,1,?)", dbm.hashPassword('demo-viewer-1'), Date.now());
  app.bump();
}

if (require.main === module) {
  loadEnvFile(path.join(__dirname, '.env'));
  const demo = process.argv.includes('--demo');
  const app = createApp(demo ? { demo: true, adminPassword: 'demo-admin-1' } : {});
  if (demo) seedDemo(app);
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, process.env.HOST).then((p) => {
    console.log('Cyclone Kaani staff check is running on port ' + p + (demo ? '  (DEMO DATA: made-up people)' : ''));
    console.log('Data folder: ' + app.dataDir);
    if (demo) console.log('Demo logins:  admin / demo-admin-1   caller / demo-caller-1   caller2 / demo-caller-2   viewer / demo-viewer-1');
  });
  const stop = () => app.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createApp, seedDemo };
