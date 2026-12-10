'use strict';
// Acceptance checks. Starts a private copy of the app on a spare port with a throw-away data folder,
// imports the workbooks and walks through the "before you say it is done" list.
//
//   npm test                                  made-up sample data
//   KAANI_CALL_LIST=... KAANI_MASTER=... KAANI_ALLOCATION=... npm test     your own workbooks
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server.js');
const S = require('../public/shared.js');

const root = path.join(__dirname, '..');
const real = !!process.env.KAANI_CALL_LIST;
const files = {
  callList: process.env.KAANI_CALL_LIST || path.join(root, 'sample', 'Sample regional call list.xlsx'),
  master: process.env.KAANI_MASTER || path.join(root, 'sample', 'Sample employee master.xlsx'),
  allocation: process.env.KAANI_ALLOCATION || path.join(root, 'sample', 'Sample starting allocation.csv'),
};

let passed = 0, failed = 0;
function check(label, ok, detail) {
  if (ok) passed++; else failed++;
  console.log((ok ? '  PASS  ' : '  FAIL  ') + label + (detail ? '  [' + detail + ']' : ''));
}
const MIN = 60000;
// The cyclone evening: 10 Dec 2026 20:30 Maldives time.
let T = Date.UTC(2026, 11, 10, 15, 30);

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kaani-test-'));
  const app = createApp({ dataDir, quiet: true, adminPassword: 'test-admin-pw', noBackups: true, tileUrl: '', now: () => T });
  const port = await app.listen(0, '127.0.0.1');
  const base = 'http://127.0.0.1:' + port;

  function client() {
    let cookie = '';
    const call = async (method, p, body) => {
      const r = await fetch(base + p, { method, headers: Object.assign({ Cookie: cookie }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
      const set = r.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const text = await r.text();
      let data = null; try { data = JSON.parse(text); } catch (e) { data = text; }
      return { status: r.status, data };
    };
    return { get: (p) => call('GET', p), post: (p, b) => call('POST', p, b || {}), login: (u, pw) => call('POST', '/api/login', { username: u, password: pw }) };
  }
  const state = async (c) => (await c.get('/api/state?v=0')).data;
  const importBody = { callList: fs.readFileSync(files.callList).toString('base64'), master: fs.readFileSync(files.master).toString('base64'), allocation: fs.readFileSync(files.allocation, 'utf8') };
  const expected = new Map(importBody.allocation.split(/\r?\n/).slice(1).filter(Boolean).map((l) => l.split(',').map((x) => x.trim())));

  console.log('\nData: ' + (real ? 'your workbooks' : 'made-up sample') + '\n');
  console.log('Logins and roles');
  const anon = client();
  check('Not signed in: no data', (await anon.get('/api/state')).status === 401);
  check('Wrong password refused', (await anon.login('admin', 'nope')).status === 401);
  const admin = client();
  check('Admin signs in', (await admin.login('admin', 'test-admin-pw')).status === 200);
  check('Password stored hashed', app.db.get("SELECT pass_hash FROM users WHERE username='admin'").pass_hash.startsWith('scrypt$') && !JSON.stringify(app.db.all('SELECT * FROM users')).includes('test-admin-pw'));

  console.log('\n1. Import, scope and starting allocation');
  const prev = (await admin.post('/api/admin/import/preview', importBody)).data;
  check('Preview: every expected figure matches', prev.checks.every((c) => c.ok), prev.checks.filter((c) => !c.ok).map((c) => c.label + ' ' + c.found + ' vs ' + c.expected).join('; '));
  check('Preview: 300 in scope, 252 regional + 48 Contact Centre Addu', prev.counts.total === 300 && prev.counts.regional === 252 && prev.counts.cca === 48);
  check('Preview: two "check location" people flagged', prev.flagged.length === 2, prev.flagged.map((f) => f.island + ' (' + f.note + ')').join('; '));
  check('Nothing saved before confirming', app.db.get('SELECT COUNT(*) n FROM staff').n === 0);
  check('Import confirmed', (await admin.post('/api/admin/import/apply', { token: prev.token })).status === 200);
  const masterRows = prev.counts.masterRows;
  check('Exactly 300 people stored, nobody else from the master (' + masterRows + ' rows)', app.db.get('SELECT COUNT(*) n FROM staff').n === 300 && app.db.get("SELECT COUNT(*) n FROM staff WHERE source='cca' AND unit<>'Contact Centre Addu'").n === 0);
  let st = await state(admin);
  const areaBy = (s) => Object.fromEntries(s.areas.map((a) => [a.key, a]));
  const nameOf = (s, id) => (s.users.find((u) => u.id === id) || {}).name;
  const perOfficer = {};
  for (const a of st.areas) { const n = nameOf(st, a.officer_id); perOfficer[n] = (perOfficer[n] || 0) + a.staff.total; }
  const twentyEight = Object.entries(perOfficer).filter(([, n]) => n === 28).map(([o]) => o);
  check('Nine officers start with 28 each', twentyEight.length === 9, Object.entries(perOfficer).map(([o, n]) => o + ' ' + n).join(', '));
  const A = areaBy(st);
  for (const [island, key] of [['Mahibadhoo', 'mahibadhoo'], ['Funadhoo', 'funadhoo'], ['Fonadhoo', 'fonadhoo'], ['Contact Centre Addu', 'cc-addu']]) {
    check(island + ' belongs to ' + expected.get(island), nameOf(st, A[key].officer_id) === expected.get(island), 'officer: ' + nameOf(st, A[key].officer_id));
  }
  check('Every island and group has the officer from the allocation file', st.areas.every((a) => nameOf(st, a.officer_id) === expected.get(a.kind === 'regional' ? a.region + ' regional management' : a.name)));
  check('Workbook HR Focal Point kept as "original owner"', st.staff.filter((s) => s.source === 'regional').every((s) => s.original_owner));
  check('UIDs and mobile numbers kept as text', st.staff.every((s) => typeof s.uid === 'string' && /^\d{4}$/.test(s.uid) && typeof s.mobile === 'string'));

  console.log('\n2. Priorities, focal points and the two-hour clock');
  let pic = S.picture(st, T);
  const high = ['muli', 'kudahuvadhoo', 'guraidhoo', 'veymandoo', 'fonadhoo', 'gamu', 'laamu-hithadhoo'];
  check('Meemu, Dhaalu, Thaa and Laamu islands start High', high.every((k) => A[k].priority === 'high'));
  check('Faafu Nilandhoo starts Watch', A.nilandhoo.priority === 'watch' && /not under the red warning/i.test(A.nilandhoo.note));
  check('Those islands start with the right officers', [...high, 'nilandhoo'].every((k) => nameOf(st, A[k].officer_id) === expected.get(A[k].name)), [...high, 'nilandhoo'].map((k) => A[k].name + ': ' + nameOf(st, A[k].officer_id)).join(', '));
  const onClockAreas = new Set(pic.rows.filter((r) => r.p.onClock && r.p.intervalMs === 2 * S.HOUR).map((r) => r.a.key));
  check('High and Watch islands are on the two-hour clock', [...high, 'nilandhoo'].every((k) => onClockAreas.has(k)));
  check('Normal islands are not on the clock (one check)', pic.rows.filter((r) => r.a.kind !== 'regional' && r.a.priority === 'normal').every((r) => !r.p.onClock));
  const rm = st.focals.filter((f) => f.area_key.startsWith('rm-'));
  const counts = {}; st.focals.forEach((f) => { counts[f.uid] = (counts[f.uid] || 0) + 1; });
  check('25 regional management focal points, five per region, each once', rm.length === 25 && new Set(rm.map((f) => f.uid)).size === 25 && rm.every((f) => counts[f.uid] === 1) && ['north', 'north-central', 'central', 'south-central', 'south'].every((r) => rm.filter((f) => f.area_key === 'rm-' + r).length === 5));
  check('Regional management counted once in the 300', new Set(st.staff.map((s) => s.uid)).size === 300 && st.areas.filter((a) => a.kind === 'regional').reduce((n, a) => n + a.staff.total, 0) === 25);
  check('Regional management on the clock', rm.every((f) => pic.persons[f.uid].onClock));
  const islands = st.areas.filter((a) => a.kind === 'island');
  check('43 islands, each with a suggested branch lead', islands.length === 43 && islands.every((a) => st.focals.some((f) => f.area_key === a.key && !f.backup)));
  check('Gadhdhoo: one suggested, one backup', st.focals.filter((f) => f.area_key === 'gadhdhoo').length === 2 && st.focals.filter((f) => f.area_key === 'gadhdhoo' && f.backup).length === 1);
  check('Branch and Contact Centre suggestions carry "to confirm"', st.focals.filter((f) => !f.area_key.startsWith('rm-')).every((f) => !f.confirmed));
  check('Contact Centre Addu focal point is its manager', st.focals.filter((f) => f.area_key === 'cc-addu').length === 1 && st.focals.find((f) => f.area_key === 'cc-addu').job_title === 'Contact Centre Manager');
  check('Seeded red warning is in force at 20:30 on 10 Dec', st.alerts.length === 1 && st.alerts[0].level === 'red' && S.alertActive(st.alerts[0], T) && st.alerts[0].atolls.join() === 'M,Dh,Th,L');

  console.log('\n3. Recording calls, live sharing, history');
  // give two officers and a viewer their logins
  const users = (await admin.get('/api/admin/users')).data.users;
  const offA = users.find((u) => u.name === nameOf(st, A.fonadhoo.officer_id));
  const offB = users.find((u) => u.name === nameOf(st, A.muli.officer_id));
  check('Imported officers cannot sign in until a password is set', users.filter((u) => u.role === 'caller').every((u) => !u.has_password) && (await client().login(offA.username, '')).status === 401);
  await admin.post('/api/admin/user', { id: offA.id, username: offA.username, name: offA.name, role: 'caller', on_calls: true, password: 'officer-a-pw' });
  await admin.post('/api/admin/user', { id: offB.id, username: offB.username, name: offB.name, role: 'caller', on_calls: true, password: 'officer-b-pw' });
  await admin.post('/api/admin/user', { username: 'director', name: 'Director', role: 'viewer', password: 'viewer-pw-1' });
  const a = client(), b = client(), viewer = client();
  check('Two officers and a viewer sign in', (await a.login(offA.username, 'officer-a-pw')).status === 200 && (await b.login(offB.username, 'officer-b-pw')).status === 200 && (await viewer.login('director', 'viewer-pw-1')).status === 200);

  const fon = st.focals.find((f) => f.area_key === 'fonadhoo' && !f.backup);
  const bBefore = await state(b);
  const T0 = T;
  check('Officer A records "Reached, Watching" for Fonadhoo', (await a.post('/api/call', { client_id: 'c1', uid: fon.uid, area_key: 'fonadhoo', outcome: 'reached', situation: 'watching', note: 'Heavy rain, branch closed early' })).status === 200);
  const bPoll = (await b.get('/api/state?v=' + bBefore.v)).data;
  check('Officer B sees it on the next poll, without refreshing', !!bPoll.focals && bPoll.focals.find((f) => f.id === fon.id).lastReachedAt === T0 && areaBy(bPoll).fonadhoo.situation.situation === 'watching');
  check('Same save sent twice is stored once', (await a.post('/api/call', { client_id: 'c1', uid: fon.uid, area_key: 'fonadhoo', outcome: 'reached', situation: 'watching' })).data.duplicate === true && app.db.get('SELECT COUNT(*) n FROM calls').n === 1);
  check('Reaching a focal point does not mark staff safe', areaBy(bPoll).fonadhoo.staff.safe === 0 && bPoll.staff.filter((s) => s.area_key === 'fonadhoo').every((s) => !s.welfare));

  T = T0 + 10 * MIN;
  await b.post('/api/call', { client_id: 'c2', uid: fon.uid, area_key: 'fonadhoo', outcome: 'noanswer' });
  st = await state(a);
  let f = st.focals.find((x) => x.id === fon.id);
  pic = S.picture(st, T);
  check('"No answer" keeps the last reached time', f.lastReachedAt === T0 && f.last.outcome === 'noanswer' && pic.persons[fon.uid].st.state === 'noanswer' && /last reached 20:30/.test(S.statusLine(pic.persons[fon.uid], pic.persons[fon.uid].st, T)), S.statusLine(pic.persons[fon.uid], pic.persons[fon.uid].st, T));
  check('Two people updating the same focal point: both entries kept', f.history.length === 2 && new Set(f.history.map((h) => h.by)).size === 2);

  // Help needed
  const muli = st.focals.find((x) => x.area_key === 'muli');
  await b.post('/api/call', { client_id: 'c3', uid: muli.uid, area_key: 'muli', outcome: 'reached', situation: 'help', note: 'Ground floor flooding' });
  st = await state(a); pic = S.picture(st, T);
  check('"Help needed" opens a red item with its note', st.escalations.length === 1 && st.escalations[0].level === 'help' && st.escalations[0].note === 'Ground floor flooding' && st.escalations[0].status === 'open');
  check('That island goes to the top of the call list', pic.rows[0].a.key === 'muli' && pic.rows[0].rank === 0);
  await b.post('/api/call', { client_id: 'c4', uid: muli.uid, area_key: 'muli', outcome: 'reached', situation: 'fine' });
  check('It stays until an officer resolves it, even after a later "All fine"', (await state(a)).escalations[0].status === 'open');
  await a.post('/api/escalation', { id: st.escalations[0].id, status: 'handling' });
  check('Being handled, then Resolved', (await state(a)).escalations[0].status === 'handling' && (await a.post('/api/escalation', { id: st.escalations[0].id, status: 'resolved' })).status === 200 && (await state(a)).escalations[0].status === 'resolved');

  console.log('\n4. Handover and re-import');
  await a.post('/api/area', { key: 'fonadhoo', note: 'Jetty closed' });
  await a.post('/api/focal', { action: 'confirm', id: fon.id });
  const callsBefore = app.db.get('SELECT COUNT(*) n FROM calls').n;
  T += MIN;
  check('Fonadhoo handed from A to B', (await a.post('/api/area', { key: 'fonadhoo', officer_id: offB.id })).status === 200);
  st = await state(a);
  f = st.focals.find((x) => x.id === fon.id);
  const hand = areaBy(st).fonadhoo.log.find((l) => l.type === 'area.handover');
  check('Handover keeps notes and history', areaBy(st).fonadhoo.officer_id === offB.id && areaBy(st).fonadhoo.note === 'Jetty closed' && f.history.length === 2 && f.lastReachedAt === T0);
  check('Handover records who and when', !!hand && hand.by === offA.name && hand.at === T && hand.detail.from === offA.name && hand.detail.to === offB.name);
  check('Dropdown counts open calls per officer', S.picture(st, T).officers[offB.id].total > 0);
  const other = st.focals.find((x) => x.area_key === 'gamu');
  await a.post('/api/focal', { action: 'caller', id: other.id, caller_id: offB.id });
  check('A single call can be handed over too', (await state(a)).focals.find((x) => x.id === other.id).caller_id === offB.id);
  const prev2 = (await admin.post('/api/admin/import/preview', importBody)).data;
  check('Re-import preview says nothing is lost', prev2.reimport.firstImport === false && prev2.reimport.added === 0 && prev2.reimport.removed.length === 0 && prev2.newFocals === 0);
  await admin.post('/api/admin/import/apply', { token: prev2.token });
  st = await state(a);
  f = st.focals.find((x) => x.id === fon.id);
  check('Re-import keeps the handover', areaBy(st).fonadhoo.officer_id === offB.id && st.focals.find((x) => x.id === other.id).caller_id === offB.id);
  check('Re-import keeps call history, notes, priorities and confirmations', app.db.get('SELECT COUNT(*) n FROM calls').n === callsBefore && f.history.length === 2 && f.confirmed === true && areaBy(st).fonadhoo.note === 'Jetty closed' && areaBy(st).muli.priority === 'high' && st.staff.length === 300 && st.focals.length === 70);

  console.log('\n5. The clock: overdue High rises to the top');
  // Reach everyone "all fine" at 21:00, then look again at 23:20.
  T = Date.UTC(2026, 11, 10, 16, 0);
  let n = 0;
  for (const x of st.focals.filter((x) => !x.backup)) await a.post('/api/call', { client_id: 'bulk' + n++, uid: x.uid, area_key: x.area_key, outcome: 'reached', situation: 'fine' });
  st = await state(a); pic = S.picture(st, T + 5 * MIN);
  check('At 21:05 everyone on the clock shows Reached with next due 23:00', pic.tot.inWindow === pic.tot.clock && pic.tot.clock === 33 && /next due 23:00/.test(S.statusLine(pic.persons[muli.uid], pic.persons[muli.uid].st, T + 5 * MIN)), pic.tot.inWindow + ' of ' + pic.tot.clock);
  check('Normal islands show done after one check', pic.tot.onceDone === pic.tot.once && pic.rows.filter((r) => !r.p.onClock).every((r) => r.st.state === 'done'));
  pic = S.picture(st, T + 2 * S.HOUR + 5 * MIN);
  check('At 23:05 they show Due now', pic.persons[muli.uid].st.state === 'due');
  pic = S.picture(st, T + 2 * S.HOUR + 20 * MIN);
  const top = pic.rows.slice(0, 7);
  check('At 23:20 the seven High islands are overdue and first in the list', top.every((r) => r.a.priority === 'high' && r.st.state === 'overdue' && r.rank === 1) && new Set(top.map((r) => r.a.key)).size === 7, top.map((r) => r.a.name).join(', '));
  check('Overdue Watch comes next, then regional management', pic.rows[7].a.key === 'nilandhoo' && pic.rows[7].rank === 2 && pic.rows[8].a.kind === 'regional' && pic.rows[8].rank === 3);
  T += 2 * S.HOUR + 20 * MIN;
  await a.post('/api/area', { key: 'muli', interval_h: 4 });
  st = await state(a);
  check('The clock can be changed per island (Muli to 4 hours: no longer overdue)', S.picture(st, T).persons[muli.uid].st.state === 'reached');
  await a.post('/api/area', { key: 'muli', interval_h: 0 });
  check('...or switched off', S.picture(await state(a), T).persons[muli.uid].onClock === false);

  console.log('\n6. Weather warning');
  st = await state(a);
  const red = st.alerts[0];
  const end = Date.UTC(2026, 11, 10, 21, 0); // 02:00 on 11 Dec, Maldives time
  check('Red warning in force at 01:59 on 11 Dec', S.alertActive(red, end - MIN));
  check('Not in force from 02:00 on 11 Dec', !S.alertActive(red, end) && S.alertPhase(red, end + MIN) === 'ended');
  T = end + 30 * MIN;
  st = await state(a);
  check('...and it stays in the history', st.alerts.length === 1 && st.alerts[0].level === 'red');
  check('A warning ending does not lower HR priority', areaBy(st).fonadhoo.priority === 'high');
  check('Officers cannot edit alerts; admin can', (await a.post('/api/admin/alert', {})).status === 403 &&
    (await admin.post('/api/admin/alert', { level: 'orange', area: 'Thaa and Laamu', atolls: ['Th', 'L'], starts_at: T, ends_at: T + 6 * S.HOUR, source: 'Maldives Meteorological Service', details: 'Test' })).status === 200);
  st = await state(a);
  const orange = st.alerts.find((x) => x.level === 'orange');
  check('Hand-entered alert shows who entered it and when', orange.entered_by === 'Admin' && orange.entered_at === T);
  await admin.post('/api/admin/alert', { id: orange.id, end: true });
  check('Admin can end an alert; it stays in history', !S.alertActive((await state(a)).alerts.find((x) => x.id === orange.id), T + 1) && (await state(a)).alerts.length === 2);

  console.log('\n7. Viewer privacy');
  const vs = await state(viewer);
  const vText = JSON.stringify(vs);
  const mobiles = app.db.all('SELECT mobile FROM staff').map((r) => r.mobile).filter(Boolean);
  check('Viewer gets no mobile numbers', !('staff' in vs) && vs.focals.every((x) => !('mobile' in x)) && mobiles.every((m) => !vText.includes(m)));
  check('Viewer cannot record calls or change anything', (await viewer.post('/api/call', { uid: fon.uid, area_key: 'fonadhoo', outcome: 'reached' })).status === 403 && (await viewer.post('/api/area', { key: 'muli', priority: 'normal' })).status === 403);
  check('Viewer cannot reach admin screens or the backup', (await viewer.get('/api/admin/users')).status === 403 && (await viewer.get('/api/admin/backup')).status === 403);
  await a.post('/api/staff-update', { client_id: 's1', uid: st.staff[0].uid, contact: 'reached', welfare: 'help', note: 'Private detail about this person' });
  const vs2 = await state(viewer);
  check('Viewer sees that a staff member needs help, but not who or the note', vs2.escalations.some((e) => e.source === 'staff' && e.status === 'open' && e.note === '' && e.person === '') && !JSON.stringify(vs2).includes('Private detail'));
  const csvV = (await viewer.get('/api/calls.csv')).data, csvA = (await a.get('/api/calls.csv')).data;
  check('Call log CSV has no phone numbers (viewer copy has no staff-list rows)', mobiles.every((m) => !csvA.includes(m)) && !csvV.includes('Staff list') && csvA.includes('Staff list') && csvA.split('\n').length > 70);

  console.log('\n8. Staff list');
  st = await state(a);
  const s0 = st.staff.find((s) => s.uid === app.db.get("SELECT uid FROM calls WHERE client_id='s1'").uid);
  check('Contact and welfare are recorded separately', s0.contact === 'reached' && s0.welfare === 'help');
  check('Staff list has no timers and never ranks as overdue', S.picture(st, T + 48 * S.HOUR).rows.length === 69);
  const cca = st.focals.find((x) => x.area_key === 'cc-addu');
  check('A group update on Contact Centre Addu marks none of its 48 staff safe', cca.report && cca.report.situation === 'fine' && areaBy(st)['cc-addu'].staff.safe === 0 && areaBy(st)['cc-addu'].staff.total === 48);

  console.log('\n9. Cyclone track');
  check('With no track entered there is no storm', st.track === null);
  const bad = (await admin.post('/api/admin/track', { source: 'Test bulletin', tz: 'utc', wind_unit: 'kt', text: 'not a time, 2.0N, 75E, CS, 40\n2026-12-10 18:00, 2.0N, 75.0E, CS, 40' })).data;
  check('A single point or a bad line is refused with a reason', bad.ok === false && bad.errors.length > 0);
  const trackText = 'time, lat, lon, class, wind, r34\n2026-12-10 12:00, 2.0N, 77.0E, Deep Depression, 30\n2026-12-10 18:00, 2.2N, 75.5E, Cyclonic Storm, 40, 60\n2026-12-11 00:00, 2.4N, 74.0E, Cyclonic Storm, 45, 70\n2026-12-11 06:00, 2.6N, 72.5E, Cyclonic Storm, 40, 60';
  check('Admin enters a track (made-up numbers, test only)', (await admin.post('/api/admin/track', { source: 'Test bulletin 7', issued: '10 Dec 1730 IST', tz: 'utc', wind_unit: 'kt', radius_unit: 'nm', text: trackText })).data.ok === true);
  st = await state(a);
  const ca = S.closestApproach(st.track.points, areaBy(st).veymandoo.lat, areaBy(st).veymandoo.lon);
  check('Track is stored as typed: 4 points, source and who entered it', st.track.points.length === 4 && st.track.source === 'Test bulletin 7' && st.track.entered_by === 'Admin' && st.track.points[1].radii[34] === Math.round(60 * 1.852 * 10) / 10);
  check('Each island gets its distance and closest time', ca.km > 0 && ca.km < 200 && ca.t > st.track.points[0].t && ca.t < st.track.points[3].t, 'Veymandoo: ' + Math.round(ca.km) + ' km at ' + S.fmtDay(ca.t));
  check('Outside the entered period the storm has no position', S.trackAt(st.track.points, st.track.points[3].t + S.HOUR) === null);
  check('Estimated rings are off unless the admin switches them on', st.track.estimate === false);
  await admin.post('/api/admin/track', { clear: true });
  check('Track can be removed again', (await state(a)).track === null);

  console.log('\n10. Odds and ends');
  const mine = (await state(a)).focals.find((x) => x.id === fon.id).history.find((h) => h.by === offA.name && !h.void);
  await a.post('/api/call/void', { id: mine.id });
  check('A mis-tap can be struck through, not deleted', (await state(a)).focals.find((x) => x.id === fon.id).history.some((h) => h.id === mine.id && h.void) && app.db.get('SELECT COUNT(*) n FROM calls WHERE id=?', mine.id).n === 1);
  const swapTo = st.staff.find((s) => s.area_key === 'thinadhoo' && !st.focals.some((x) => x.uid === s.uid));
  const thFocal = st.focals.find((x) => x.area_key === 'thinadhoo');
  await a.post('/api/focal', { action: 'swap', id: thFocal.id, uid: swapTo.uid });
  await a.post('/api/focal', { action: 'add', area_key: 'gemanafushi', uid: swapTo.uid });
  st = await state(a);
  check('Focal point swapped; one person can cover two islands and is counted once', st.focals.filter((x) => x.uid === swapTo.uid).length === 2 && !st.focals.some((x) => x.id === thFocal.id) && S.picture(st, T).tot.people === 69);
  check('Backup file can be taken while running', (await admin.get('/api/admin/backup')).status === 200);
  check('Signing out ends the session', (await a.post('/api/logout')).status === 200 && (await a.get('/api/state')).status === 401);

  await app.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
  console.log('\n' + passed + ' passed, ' + failed + ' failed\n');
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
