'use strict';
// Reads the two workbooks, works out the 300-person scope, checks it against the expected
// figures and prepares a plan. Nothing is written until an admin confirms the plan.
const xlsx = require('./xlsx');

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const slug = (s) => norm(s).replace(/ /g, '-');

const CALL_COLS = ['UID', 'Name', 'Region', 'Island', 'Mobile Number', 'HR Focal Point'];
const MASTER_COLS = ['UID', 'Name', 'Job Title', 'Division', 'Department', 'Unit', 'Mobile Number'];

function pickColumns(table, wanted, label) {
  const byNorm = new Map(table.headers.map((h) => [norm(h), h]));
  const map = {};
  const missing = [];
  for (const w of wanted) {
    const h = byNorm.get(norm(w));
    if (h) map[w] = h; else missing.push(w);
  }
  if (missing.length) {
    throw new Error(label + ' is missing column' + (missing.length > 1 ? 's' : '') + ': ' + missing.join(', ') +
      '. Columns found: ' + table.headers.join(', ') + '. Check the two files are in the right boxes.');
  }
  return table.rows.map((r) => { const o = { _row: r._row }; for (const w of wanted) o[w] = r[map[w]] || ''; return o; });
}

function titleRank(title) {
  const t = String(title || '').toLowerCase();
  if (/\b(head|manager|in-charge|in charge)\b/.test(t)) return 6;
  if (/\blead\b/.test(t)) return 5;
  if (/\bsenior\b/.test(t)) return 4;
  if (/supervisor|specialist/.test(t)) return 3;
  if (/intern|trainee/.test(t)) return 1;
  if (/messenger|driver|cleaner|labou?rer|attendant/.test(t)) return 0;
  return 2;
}

function parseAllocationCsv(text) {
  const out = [];
  String(text || '').replace(/^﻿/, '').split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (i === 0 && /area|island|group/i.test(cells[0]) && /officer|caller|owner/i.test(cells[1] || '')) return;
    out.push({ line: i + 1, area: cells[0] || '', officer: cells[1] || '' });
  });
  return out;
}

function analyse(db, gaz, files) {
  const issues = [];   // things a person should look at
  const checks = [];   // expected figure against what the workbooks hold
  const call = pickColumns(xlsx.readTable(files.callList), CALL_COLS, 'The regional call list');
  const master = pickColumns(xlsx.readTable(files.master), MASTER_COLS, 'The employee master');

  // ----- gazetteer lookups -----
  const islandByName = new Map();
  for (const g of gaz.islands) {
    g.key = slug(g.name);
    islandByName.set(norm(g.name), g);
    for (const a of g.aliases || []) islandByName.set(norm(a), g);
  }
  const regionByName = new Map(gaz.regions.map((r) => [norm(r), r]));

  // ----- master -----
  const masterByUid = new Map();
  const dupMaster = new Set();
  for (const m of master) {
    if (!m.UID) { issues.push('Employee master row ' + m._row + ' has no UID and was skipped.'); continue; }
    if (masterByUid.has(m.UID)) dupMaster.add(m.UID); else masterByUid.set(m.UID, m);
  }
  if (dupMaster.size) issues.push('UID appears more than once in the employee master (first row used): ' + [...dupMaster].join(', '));
  const shortUid = master.filter((m) => m.UID && !/^\d{4,}$/.test(m.UID)).length;
  if (shortUid) issues.push(shortUid + ' UID(s) in the employee master are not four digits. If Excel stored them as numbers, leading zeros were lost; format the column as text and re-export.');

  // ----- regional call list -----
  const staff = [];
  const seen = new Set();
  const areas = new Map();
  const ensureArea = (a) => { if (!areas.has(a.key)) areas.set(a.key, Object.assign({ staff: [], owners: {} }, a)); return areas.get(a.key); };
  let nameDiff = 0, mobileDiff = 0;
  const missingInMaster = [];
  const unknownIslands = new Set();

  for (const r of call) {
    if (!r.UID) { issues.push('Call list row ' + r._row + ' has no UID and was skipped.'); continue; }
    if (seen.has(r.UID)) { issues.push('UID ' + r.UID + ' appears more than once in the call list (first row used).'); continue; }
    seen.add(r.UID);
    const m = masterByUid.get(r.UID);
    if (!m) missingInMaster.push(r.UID);
    else {
      if (norm(m.Name) !== norm(r.Name)) nameDiff++;
      if (m['Mobile Number'] !== r['Mobile Number']) mobileDiff++;
    }
    const region = regionByName.get(norm(r.Region)) || r.Region;
    if (!regionByName.has(norm(r.Region))) issues.push('UID ' + r.UID + ' has an unexpected region "' + r.Region + '".');
    let area, check = null;
    if (!r.Island) {
      area = ensureArea({ key: 'rm-' + slug(region), name: 'Regional management', kind: 'regional', region, atoll: null, lat: null, lon: null });
    } else {
      const g = islandByName.get(norm(r.Island));
      if (g) {
        area = ensureArea({ key: g.key, name: g.name, kind: 'island', region: g.region, atoll: g.atoll, lat: g.lat, lon: g.lon, same_as: g.sameAs || null, defPriority: g.priority || 'normal', defNote: g.note || '' });
        if (norm(g.region) !== norm(region)) issues.push('UID ' + r.UID + ': the call list puts ' + g.name + ' in ' + region + ' but it is expected in ' + g.region + '.');
        if (norm(g.name) !== norm(r.Island)) issues.push('Island "' + r.Island + '" read as ' + g.name + ' (UID ' + r.UID + ').');
        if (m && m.Unit && islandByName.get(norm(m.Unit)) !== g) check = 'Unit in the master says ' + m.Unit;
      } else {
        unknownIslands.add(r.Island);
        area = ensureArea({ key: slug(r.Island), name: r.Island, kind: 'island', region, atoll: null, lat: null, lon: null });
      }
    }
    const s = {
      uid: r.UID, name: r.Name || (m && m.Name) || '', mobile: r['Mobile Number'] || (m && m['Mobile Number']) || '',
      job_title: m ? m['Job Title'] : '', division: m ? m.Division : '', department: m ? m.Department : '', unit: m ? m.Unit : '',
      region, area_key: area.key, source: 'regional', original_owner: r['HR Focal Point'] || '', check_location: check,
    };
    staff.push(s); area.staff.push(s);
    if (s.original_owner) area.owners[s.original_owner] = (area.owners[s.original_owner] || 0) + 1;
  }
  if (missingInMaster.length) issues.push(missingInMaster.length + ' call-list UID(s) are not in the employee master, so they have no job title: ' + missingInMaster.join(', '));
  if (nameDiff) issues.push(nameDiff + ' name(s) are spelled differently in the two workbooks. The call list spelling is used.');
  if (mobileDiff) issues.push(mobileDiff + ' mobile number(s) differ between the two workbooks. The call list number is used.');
  for (const u of unknownIslands) issues.push('Island "' + u + '" is not in the island list, so it has no place on the map.');
  for (const g of gaz.islands) if (!areas.has(g.key)) issues.push('No staff listed for ' + g.name + ' (expected from the island list).');

  // ----- Contact Centre Addu -----
  const ccaArea = { key: 'cc-addu', name: gaz.cca.name, kind: 'group', region: gaz.cca.region, atoll: gaz.cca.atoll, lat: gaz.cca.lat, lon: gaz.cca.lon };
  const cca = [];
  const overlap = [];
  for (const m of masterByUid.values()) {
    if (norm(m.Unit) !== norm(gaz.ccaUnit)) continue;
    if (seen.has(m.UID)) { overlap.push(m.UID); continue; }
    cca.push({ uid: m.UID, name: m.Name, mobile: m['Mobile Number'], job_title: m['Job Title'], division: m.Division, department: m.Department, unit: m.Unit,
      region: gaz.cca.region, area_key: ccaArea.key, source: 'cca', original_owner: '', check_location: null });
  }
  if (overlap.length) issues.push(overlap.length + ' ' + gaz.ccaUnit + ' staff are also in the regional call list and stay with their island: ' + overlap.join(', '));
  if (cca.length) { const a = ensureArea(ccaArea); for (const s of cca) { staff.push(s); a.staff.push(s); } }

  // ----- expected figures -----
  const exp = gaz.expected;
  const regional = staff.filter((s) => s.source === 'regional');
  const push = (label, expected, found) => checks.push({ label, expected, found, ok: expected === found });
  push('Regional call list staff', exp.regional, regional.length);
  push(gaz.ccaUnit + ' staff', exp.cca, cca.length);
  push('Total in scope', exp.regional + exp.cca, staff.length);
  for (const r of gaz.regions) {
    const inRegion = regional.filter((s) => s.region === r);
    push(r + ' staff', exp.regions[r].staff, inRegion.length);
    push(r + ' regional management (no island)', exp.regions[r].management, inRegion.filter((s) => s.area_key.startsWith('rm-')).length);
  }
  push('Islands', gaz.islands.length, [...areas.values()].filter((a) => a.kind === 'island').length);
  const flagged = staff.filter((s) => s.check_location);

  // ----- who calls whom -----
  const existingAreas = new Map(db.all('SELECT a.key, a.officer_id, u.name AS officer FROM areas a LEFT JOIN users u ON u.id=a.officer_id').map((a) => [a.key, a]));
  const alloc = new Map();
  let allocSource = 'workbook';
  if (files.allocation && files.allocation.trim()) {
    allocSource = 'file';
    for (const row of parseAllocationCsv(files.allocation)) {
      let key = null;
      const n = norm(row.area);
      if (islandByName.has(n)) key = islandByName.get(n).key;
      else if (n === norm(gaz.cca.name)) key = 'cc-addu';
      else {
        const m = /^(.*) regional management$/.exec(n);
        if (m && regionByName.has(m[1])) key = 'rm-' + slug(regionByName.get(m[1]));
        else if (areas.has(slug(row.area))) key = slug(row.area);
      }
      if (!key || !areas.has(key)) { issues.push('Allocation file line ' + row.line + ': "' + row.area + '" does not match an island or group in the workbooks.'); continue; }
      if (!row.officer) { issues.push('Allocation file line ' + row.line + ': no officer given for ' + row.area + '.'); continue; }
      if (alloc.has(key) && alloc.get(key) !== row.officer) issues.push('Allocation file line ' + row.line + ': ' + row.area + ' is listed twice. The last line is used.');
      alloc.set(key, row.officer);
    }
  }
  const areaList = [...areas.values()];
  const regionOrder = (r) => { const i = gaz.regions.indexOf(r); return i < 0 ? 99 : i; };
  areaList.sort((a, b) => regionOrder(a.region) - regionOrder(b.region) || (a.kind === 'regional' ? -1 : b.kind === 'regional' ? 1 : 0) || (a.kind === 'group') - (b.kind === 'group') || (b.lat || 0) - (a.lat || 0));
  areaList.forEach((a, i) => { a.sort = i; });

  for (const a of areaList) {
    const ex = existingAreas.get(a.key);
    const top = Object.entries(a.owners).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
    a.workbookOwners = top.map(([n, c]) => n + ' ' + c).join(', ');
    if (ex) { a.officer = ex.officer || ''; a.officerFrom = 'kept'; continue; }
    if (alloc.has(a.key)) { a.officer = alloc.get(a.key); a.officerFrom = 'file'; }
    else if (top.length) {
      a.officer = top[0][0]; a.officerFrom = 'workbook';
      if (allocSource === 'file') issues.push(a.name + (a.kind === 'regional' ? ' (' + a.region + ')' : '') + ' is not in the allocation file. Using the workbook\'s HR Focal Point (' + a.officer + ').');
    } else { a.officer = ''; a.officerFrom = 'none'; issues.push(a.name + ' has no officer yet. Set one from its caller dropdown after the import.'); }
  }
  const perOfficer = {};
  for (const a of areaList) {
    const k = a.officer || '(no officer)';
    perOfficer[k] = perOfficer[k] || { officer: k, staff: 0, areas: [] };
    perOfficer[k].staff += a.staff.length;
    perOfficer[k].areas.push((a.kind === 'regional' ? a.region + ' regional management' : a.name) + ' ' + a.staff.length);
  }

  // ----- focal point suggestions (only for areas that have none yet) -----
  const haveFocals = new Set(db.all('SELECT DISTINCT area_key FROM focals WHERE active=1').map((r) => r.area_key));
  const focals = [];
  const tally = { regional: 0, lead: 0, leadTwo: 0, senior: 0, cca: 0 };
  const byUid = (x, y) => x.uid.localeCompare(y.uid, 'en', { numeric: true });
  for (const a of areaList) {
    if (haveFocals.has(a.key)) continue;
    if (a.kind === 'regional') {
      a.staff.slice().sort((x, y) => titleRank(y.job_title) - titleRank(x.job_title) || /head|in-charge/i.test(y.job_title) - /head|in-charge/i.test(x.job_title) || byUid(x, y))
        .forEach((s) => { focals.push({ area_key: a.key, uid: s.uid, backup: 0, confirmed: 1, reason: 'Regional management' }); tally.regional++; });
    } else if (a.kind === 'group') {
      const mgr = a.staff.filter((s) => norm(s.job_title) === norm(gaz.ccaLeadTitle)).sort(byUid);
      if (mgr.length) { focals.push({ area_key: a.key, uid: mgr[0].uid, backup: 0, confirmed: 0, reason: gaz.ccaLeadTitle }); tally.cca++; }
      else issues.push('No ' + gaz.ccaLeadTitle + ' found for ' + a.name + '. Pick a focal point by hand.');
      if (mgr.length > 1) issues.push('More than one ' + gaz.ccaLeadTitle + ' found. The first is suggested.');
    } else {
      const leads = a.staff.filter((s) => norm(s.job_title) === norm(gaz.leadTitle)).sort(byUid);
      if (leads.length === 1) { focals.push({ area_key: a.key, uid: leads[0].uid, backup: 0, confirmed: 0, reason: gaz.leadTitle }); tally.lead++; }
      else if (leads.length > 1) {
        leads.forEach((s, i) => focals.push({ area_key: a.key, uid: s.uid, backup: i ? 1 : 0, confirmed: 0, reason: gaz.leadTitle + (i ? ' (backup)' : ' (one of ' + leads.length + ' here)') }));
        tally.leadTwo++;
      } else if (a.staff.length) {
        const ranked = a.staff.slice().sort((x, y) => titleRank(y.job_title) - titleRank(x.job_title) || byUid(x, y));
        const tie = ranked.length > 1 && titleRank(ranked[0].job_title) === titleRank(ranked[1].job_title);
        focals.push({ area_key: a.key, uid: ranked[0].uid, backup: 0, confirmed: 0, reason: 'No ' + gaz.leadTitle + ' here. Most senior by job title' + (tie ? ' (tie, lowest staff number)' : '') });
        tally.senior++;
      }
    }
  }

  // ----- what a re-import would change -----
  const current = new Map(db.all('SELECT uid, name, mobile, job_title, area_key, active FROM staff').map((s) => [s.uid, s]));
  const incoming = new Set(staff.map((s) => s.uid));
  const added = staff.filter((s) => !current.has(s.uid) || !current.get(s.uid).active).length;
  const removed = [...current.values()].filter((s) => s.active && !incoming.has(s.uid)).map((s) => s.uid);
  const moved = staff.filter((s) => current.has(s.uid) && current.get(s.uid).active && current.get(s.uid).area_key !== s.area_key).length;
  const firstImport = current.size === 0;

  return {
    checks, issues,
    counts: { total: staff.length, regional: regional.length, cca: cca.length, masterRows: master.length, callRows: call.length, areas: areaList.length },
    flagged: flagged.map((s) => ({ uid: s.uid, name: s.name, island: areas.get(s.area_key).name, note: s.check_location })),
    allocation: { source: allocSource, perOfficer: Object.values(perOfficer).sort((a, b) => a.officer.localeCompare(b.officer)) },
    areaTable: areaList.map((a) => ({ key: a.key, name: a.kind === 'regional' ? a.region + ' regional management' : a.name, region: a.region, staff: a.staff.length, officer: a.officer, officerFrom: a.officerFrom, workbookOwners: a.workbookOwners })),
    focalTally: tally, newFocals: focals.length,
    reimport: { firstImport, added, removed, moved },
    _apply: { staff, areas: areaList, focals, regions: gaz.regions },
  };
}

function apply(db, plan, user, now) {
  const p = plan._apply;
  const userByName = new Map(db.all('SELECT id, name FROM users').map((u) => [norm(u.name), u.id]));
  const usernames = new Set(db.all('SELECT username FROM users').map((u) => u.username));
  db.tx(() => {
    p.regions.forEach((r, i) => db.run('INSERT INTO regions(key,name,sort) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET name=excluded.name, sort=excluded.sort', slug(r), r, i));
    for (const a of p.areas) {
      const exists = db.get('SELECT key FROM areas WHERE key=?', a.key);
      if (exists) {
        db.run('UPDATE areas SET name=?, kind=?, region=?, atoll=?, lat=?, lon=?, same_as=?, sort=? WHERE key=?', a.name, a.kind, a.region, a.atoll, a.lat, a.lon, a.same_as || null, a.sort, a.key);
        continue;
      }
      let officerId = null;
      if (a.officer) {
        officerId = userByName.get(norm(a.officer));
        if (!officerId) {
          let un = slug(a.officer).replace(/-/g, '') || 'officer';
          while (usernames.has(un)) un += '2';
          usernames.add(un);
          officerId = Number(db.run('INSERT INTO users(username,name,role,on_calls,pass_hash,active,created_at) VALUES(?,?,?,1,NULL,1,?)', un, a.officer, 'caller', now).lastInsertRowid);
          userByName.set(norm(a.officer), officerId);
        } else db.run('UPDATE users SET on_calls=1 WHERE id=?', officerId);
      }
      db.run('INSERT INTO areas(key,name,kind,region,atoll,lat,lon,same_as,officer_id,priority,interval_h,note,note_at,sort) VALUES(?,?,?,?,?,?,?,?,?,?,2,?,?,?)',
        a.key, a.name, a.kind, a.region, a.atoll, a.lat, a.lon, a.same_as || null, officerId, a.defPriority || 'normal', a.defNote || '', a.defNote ? now : null, a.sort);
    }
    const incoming = new Set();
    for (const s of p.staff) {
      incoming.add(s.uid);
      db.run(`INSERT INTO staff(uid,name,job_title,division,department,unit,mobile,region,area_key,source,original_owner,check_location,active)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1)
              ON CONFLICT(uid) DO UPDATE SET name=excluded.name, job_title=excluded.job_title, division=excluded.division, department=excluded.department,
                unit=excluded.unit, mobile=excluded.mobile, region=excluded.region, area_key=excluded.area_key, source=excluded.source,
                original_owner=excluded.original_owner, check_location=excluded.check_location, active=1`,
        s.uid, s.name, s.job_title, s.division, s.department, s.unit, s.mobile, s.region, s.area_key, s.source, s.original_owner, s.check_location);
    }
    for (const row of db.all('SELECT uid FROM staff WHERE active=1')) if (!incoming.has(row.uid)) db.run('UPDATE staff SET active=0 WHERE uid=?', row.uid);
    for (const f of p.focals) {
      db.run('INSERT OR IGNORE INTO focals(area_key,uid,backup,confirmed,confirmed_at,reason,active) VALUES(?,?,?,?,?,?,1)', f.area_key, f.uid, f.backup, f.confirmed, f.confirmed ? now : null, f.reason);
    }
    db.run('INSERT INTO events(at,by_id,type,ref,detail) VALUES(?,?,?,?,?)', now, user.id, 'import', null, JSON.stringify({ counts: plan.counts, reimport: plan.reimport }));
  });
}

module.exports = { analyse, apply, slug, norm };
