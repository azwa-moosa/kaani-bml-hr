'use strict';
// Builds the one shared picture every browser polls for. Viewers get a cut-down copy:
// no mobile numbers, no staff list and no notes about individual staff.
const S = require('../public/shared.js');

function build(db, forViewer) {
  const users = db.all('SELECT id, name, role, on_calls, active FROM users ORDER BY name COLLATE NOCASE');
  const userName = new Map(users.map((u) => [u.id, u.name]));
  const who = (id) => (id ? userName.get(id) || 'someone' : null);
  const regions = db.all('SELECT key, name, note, note_by, note_at FROM regions ORDER BY sort').map((r) => Object.assign(r, { note_by: who(r.note_by) }));
  const areas = db.all('SELECT * FROM areas ORDER BY sort');
  const staffRows = db.all('SELECT * FROM staff WHERE active=1 ORDER BY name COLLATE NOCASE');
  const allStaff = new Map(db.all('SELECT uid, name, job_title, mobile, area_key, active FROM staff').map((s) => [s.uid, s]));
  const focalRows = db.all('SELECT * FROM focals WHERE active=1 ORDER BY backup, id');
  const calls = db.all('SELECT * FROM calls ORDER BY at, id');

  // ----- roll the call log up -----
  const person = new Map();      // uid -> focal-call facts
  const areaSit = new Map();     // area -> latest reported situation
  const ownReport = new Map();   // "uid|area" -> what that person last reported for that area
  const staffNow = new Map();    // uid -> staff-list facts
  for (const c of calls) {
    if (c.kind === 'focal') {
      let p = person.get(c.uid);
      if (!p) person.set(c.uid, (p = { lastReachedAt: 0, lastReachedBy: null, last: null, history: [] }));
      p.history.push({ id: c.id, at: c.at, by: who(c.by_id), by_id: c.by_id, area_key: c.area_key, outcome: c.outcome, situation: c.situation, note: c.note, void: !!c.void_at });
      if (c.void_at) continue;
      if (c.outcome === 'reached' && c.at >= p.lastReachedAt) { p.lastReachedAt = c.at; p.lastReachedBy = who(c.by_id); }
      p.last = { outcome: c.outcome, at: c.at, by: who(c.by_id) };
      if (c.situation && c.area_key) {
        areaSit.set(c.area_key, { situation: c.situation, at: c.at, by: who(c.by_id), note: c.note, uid: c.uid });
        ownReport.set(c.uid + '|' + c.area_key, { situation: c.situation, at: c.at, note: c.note });
      }
    } else if (!c.void_at) {
      let s = staffNow.get(c.uid);
      if (!s) staffNow.set(c.uid, (s = { contact: null, contact_at: null, welfare: null, welfare_at: null, note: '', at: null, by: null, entries: 0 }));
      if (c.outcome) { s.contact = c.outcome; s.contact_at = c.at; }
      if (c.welfare) { s.welfare = c.welfare; s.welfare_at = c.at; }
      if (c.note) s.note = c.note;
      s.at = c.at; s.by = who(c.by_id); s.entries++;
    }
  }

  // ----- recent changes per area (handovers, priority, notes) -----
  const log = new Map();
  for (const e of db.all("SELECT * FROM events WHERE ref IS NOT NULL ORDER BY id DESC LIMIT 600")) {
    const list = log.get(e.ref) || [];
    if (list.length < 6) { list.push({ at: e.at, by: who(e.by_id), type: e.type, detail: safeJson(e.detail) }); log.set(e.ref, list); }
  }

  const areaOut = areas.map((a) => {
    const mine = staffRows.filter((s) => s.area_key === a.key);
    const prog = { total: mine.length, reached: 0, noanswer: 0, safe: 0, affected: 0, help: 0, urgent: 0, unknown: 0 };
    for (const s of mine) {
      const n = staffNow.get(s.uid);
      if (n && n.contact === 'reached') prog.reached++;
      else if (n && n.contact === 'noanswer') prog.noanswer++;
      const w = n && n.welfare;
      if (w === 'safe') prog.safe++; else if (w === 'affected') prog.affected++; else if (w === 'help') prog.help++; else if (w === 'urgent') prog.urgent++; else prog.unknown++;
    }
    const sit = areaSit.get(a.key) || null;
    return {
      key: a.key, name: a.name, kind: a.kind, region: a.region, atoll: a.atoll, lat: a.lat, lon: a.lon, same_as: a.same_as,
      officer_id: a.officer_id, priority: a.priority, interval_h: a.interval_h,
      note: a.note, note_by: who(a.note_by), note_at: a.note_at,
      staff: prog, check_location: mine.filter((s) => s.check_location).length,
      situation: sit ? { situation: sit.situation, at: sit.at, by: sit.by, note: sit.note, from: (allStaff.get(sit.uid) || {}).name || '' } : null,
      log: log.get(a.key) || [],
    };
  });

  const focals = focalRows.map((f) => {
    const s = allStaff.get(f.uid) || { name: '(unknown)', job_title: '', mobile: '', active: 0 };
    const p = person.get(f.uid) || { lastReachedAt: 0, lastReachedBy: null, last: null, history: [] };
    const o = {
      id: f.id, area_key: f.area_key, uid: f.uid, name: s.name, job_title: s.job_title, backup: !!f.backup,
      confirmed: !!f.confirmed, confirmed_by: who(f.confirmed_by), caller_id: f.caller_id, reason: f.reason, left: !s.active,
      lastReachedAt: p.lastReachedAt || null, lastReachedBy: p.lastReachedBy, last: p.last,
      report: ownReport.get(f.uid + '|' + f.area_key) || null,
      history: p.history.slice(-6).reverse(),
    };
    if (!forViewer) o.mobile = s.mobile;
    return o;
  });

  const escalations = db.all("SELECT * FROM escalations WHERE status!='resolved' OR resolved_at > ? ORDER BY CASE level WHEN 'urgent' THEN 0 ELSE 1 END, opened_at", Date.now() - 12 * S.HOUR).map((e) => {
    const individual = e.source === 'staff';
    const s = allStaff.get(e.uid);
    return {
      id: e.id, area_key: e.area_key, source: e.source, level: e.level, status: e.status,
      note: forViewer && individual ? '' : e.note,
      person: forViewer && individual ? '' : (s ? s.name : ''),
      opened_at: e.opened_at, opened_by: who(e.opened_by), updated_at: e.updated_at,
      handling_by: who(e.handling_by), handling_at: e.handling_at, resolved_by: who(e.resolved_by), resolved_at: e.resolved_at,
    };
  });

  const alerts = db.all('SELECT * FROM alerts ORDER BY starts_at DESC, id DESC').map((a) => Object.assign(a, { atolls: a.atolls ? a.atolls.split(',') : [] }));
  const t = db.get('SELECT * FROM tracks ORDER BY id DESC LIMIT 1');
  const track = t && !t.cleared ? { id: t.id, source: t.source, issued: t.issued, wind_unit: t.wind_unit, estimate: !!t.estimate, points: safeJson(t.points) || [], entered_by: t.entered_by, entered_at: t.entered_at, raw: t.raw, tz: t.tz, radius_unit: t.radius_unit } : null;

  const out = {
    users: users.filter((u) => u.active).map((u) => ({ id: u.id, name: u.name, role: u.role, on_calls: !!u.on_calls })),
    regions, areas: areaOut, focals, escalations, alerts, track,
    imported: staffRows.length > 0,
  };
  if (!forViewer) {
    out.staff = staffRows.map((s) => {
      const n = staffNow.get(s.uid) || {};
      return { uid: s.uid, name: s.name, job_title: s.job_title, mobile: s.mobile, area_key: s.area_key, source: s.source,
        original_owner: s.original_owner, check_location: s.check_location,
        contact: n.contact || null, contact_at: n.contact_at || null, welfare: n.welfare || null, welfare_at: n.welfare_at || null, note: n.note || '', at: n.at || null, by: n.by || null };
    });
  }
  return out;
}

function safeJson(s) { try { return JSON.parse(s); } catch (e) { return null; } }

// Call log as CSV. Never includes phone numbers. Viewers get focal-point calls only.
function callsCsv(db, forViewer) {
  const users = new Map(db.all('SELECT id, name FROM users').map((u) => [u.id, u.name]));
  const staff = new Map(db.all('SELECT uid, name FROM staff').map((s) => [s.uid, s.name]));
  const areas = new Map(db.all('SELECT key, name, region, kind FROM areas').map((a) => [a.key, a]));
  const q = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const lines = [['Time (Maldives)', 'Recorded by', 'List', 'Region', 'Island or group', 'UID', 'Person', 'Contact', 'Situation reported', 'Welfare', 'Note', 'Marked as mistake'].join(',')];
  const SIT = { fine: 'All fine', watching: 'Watching', help: 'Help needed', urgent: 'Urgent' };
  const WEL = { safe: 'Safe', affected: 'Affected but safe', help: 'Needs help', urgent: 'Urgent' };
  for (const c of db.all('SELECT * FROM calls ORDER BY at, id')) {
    if (forViewer && c.kind !== 'focal') continue;
    const a = areas.get(c.area_key) || {};
    lines.push([
      S.fmtFull(c.at), users.get(c.by_id) || '', c.kind === 'focal' ? 'Focal point' : 'Staff list', a.region || '',
      a.kind === 'regional' ? 'Regional management' : a.name || '', c.uid, staff.get(c.uid) || '',
      c.outcome === 'reached' ? 'Reached' : c.outcome === 'noanswer' ? 'No answer' : '', SIT[c.situation] || '', WEL[c.welfare] || '', c.note || '',
      c.void_at ? 'Yes, by ' + (users.get(c.void_by) || '') : '',
    ].map(q).join(','));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}

module.exports = { build, callsCsv };
