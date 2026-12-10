/* Cyclone Kaani staff check: browser side. The server is the only store; this file keeps nothing important. */
(function () {
  'use strict';
  var S = window.KShared;
  var st = null, me = null, cfg = null, D = null;
  var skew = 0, version = 0, offline = false, signedOut = false, pollTimer = null;
  var ui = {
    view: null, filter: 'mine', sit: null, more: null, openArea: null, pick: null, drafts: {},
    staffWho: 'mine', staffShow: 'all', mapTab: 'list', mapArea: null, sliderT: null, playing: null,
    failed: [], saving: 0, adminUsers: null, plan: null, editUser: null, editAlert: null, trackCheck: null, meMenu: false,
  };
  var SIT = { fine: 'All fine', watching: 'Watching', help: 'Help needed', urgent: 'Urgent' };
  var WEL = { safe: 'Safe', affected: 'Affected but safe', help: 'Needs help', urgent: 'Urgent' };
  var PRI = { normal: 'Normal', watch: 'Watch', high: 'High' };
  var LEVEL = { white: 'White', yellow: 'Yellow', orange: 'Orange', red: 'Red' };
  var PHONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1 11.4 11.4 0 0 0 .57 3.6 1 1 0 0 1-.25 1z"/></svg>';

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function nowMs() { return Date.now() + skew; }
  function T(ms) { return S.fmt(ms, nowMs()); }
  function uid() {
    var b = new Uint8Array(16); (window.crypto || window.msCrypto).getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  }
  function canCall() { return me && me.role !== 'viewer'; }
  function isAdmin() { return me && me.role === 'admin'; }
  function telHref(m) { var d = String(m || '').replace(/[^\d+]/g, ''); return 'tel:' + (d.charAt(0) === '+' ? d : d.length === 7 ? '+960' + d : d); }
  function atollName(code) { return cfg && cfg.atolls[code] ? cfg.atolls[code].name : code || ''; }
  function areaLabel(a) { return a.kind === 'regional' ? a.region + ' regional management' : a.name; }
  function areaFull(a) { return areaLabel(a) + (a.kind === 'island' && a.atoll ? ' (' + atollName(a.atoll) + ')' : ''); }

  // ---------- talking to the server ----------
  function request(method, path, body) {
    return fetch(path, { method: method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        var isJson = (r.headers.get('content-type') || '').indexOf('json') >= 0;
        return (isJson ? r.json() : Promise.resolve(null)).then(function (data) {
          if (r.status === 401 && path !== '/api/login') showLogin();
          if (!r.ok) { var e = new Error((data && data.error) || 'The server refused that (' + r.status + ').'); e.status = r.status; throw e; }
          return data;
        });
      });
  }
  function poll(force) {
    clearTimeout(pollTimer);
    if (signedOut) return;
    request('GET', '/api/state?v=' + (force ? 0 : version)).then(function (d) {
      skew = d.now - Date.now();
      var was = offline; offline = false;
      if (d.me) { st = d; me = d.me; cfg = d.config; version = d.v; onState(); }
      else if (was) renderChrome();
      setConn();
    }).catch(function (e) {
      if (e.status === 401) return;
      offline = true; setConn(); if (st) renderChrome();
    }).then(function () { if (!signedOut) pollTimer = setTimeout(poll, 3000); });
  }
  // "Saved" is only ever shown after the server has confirmed.
  function save(desc, path, body, done) {
    ui.saving++; setConn();
    return request('POST', path, body).then(function (res) {
      ui.saving--; toast('Saved'); if (done) done(res); ui.refresh = true; poll(true); return res;
    }, function (e) {
      ui.saving--;
      if (e.status && e.status !== 401) toast(e.message, true);
      else if (!e.status) { ui.failed.push({ desc: desc, path: path, body: body, done: done }); renderFailed(); }
      setConn();
    });
  }
  function setConn() {
    var el = $('conn'); if (!el) return;
    var s = offline ? 'off' : ui.saving ? 'saving' : 'live';
    el.setAttribute('data-s', s);
    $('connText').textContent = offline ? 'Offline' : ui.saving ? 'Saving' : 'Live';
    $('offline').hidden = !offline;
  }
  var toastTimer = null;
  function toast(msg, bad) {
    var t = $('toast'); t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, bad ? 6000 : 1600);
  }
  function renderFailed() {
    $('failed').innerHTML = ui.failed.map(function (f, i) {
      return '<div class="banner"><b>Not saved:</b> ' + esc(f.desc) + ' <button class="btn sm primary" data-act="retry" data-i="' + i + '">Retry</button> <button class="btn sm" data-act="discard" data-i="' + i + '">Discard</button></div>';
    }).join('');
  }

  // ---------- sign in ----------
  function showLogin() {
    signedOut = true; clearTimeout(pollTimer);
    $('app').hidden = true; $('login').hidden = false; $('loginPass').value = '';
  }
  $('login').addEventListener('submit', function (ev) {
    ev.preventDefault();
    $('loginErr').textContent = '';
    request('POST', '/api/login', { username: $('loginUser').value, password: $('loginPass').value }).then(function () {
      signedOut = false; $('login').hidden = true; version = 0; st = null; ui.view = null; poll(true);
    }).catch(function (e) { $('loginErr').textContent = e.status ? e.message : 'Cannot reach the server. Check your connection.'; });
  });

  // ---------- work out the picture from the shared state ----------
  function derive() {
    var now = nowMs();
    var d = S.picture(st, now);
    d.closest = {}; d.activeAlerts = []; d.warnAtolls = {};
    var sp = { total: 0, reached: 0, noanswer: 0, safe: 0, affected: 0, help: 0, urgent: 0, unknown: 0 };
    st.areas.forEach(function (a) { Object.keys(sp).forEach(function (k) { sp[k] += a.staff[k]; }); });
    d.staff = sp;
    st.alerts.forEach(function (al) {
      if (S.alertActive(al, now)) { d.activeAlerts.push(al); al.atolls.forEach(function (c) { d.warnAtolls[c] = al.level; }); }
    });
    if (st.track) st.areas.forEach(function (a) { if (a.lat != null) d.closest[a.key] = S.closestApproach(st.track.points, a.lat, a.lon); });
    D = d;
  }
  function onState() {
    $('app').hidden = false; $('login').hidden = true;
    if (!ui.view) ui.view = (location.hash.replace('#', '') || (me.role === 'viewer' ? 'map' : 'focal'));
    if (ui.filter === 'mine' && !me.on_calls) ui.filter = 'all';
    if (ui.staffWho === 'mine' && !me.on_calls) ui.staffWho = 'all';
    derive();
    var force = ui.refresh; ui.refresh = false;
    renderAll(!force);
  }
  function keepFocus(fn) {
    var a = document.activeElement, k = a && a.getAttribute && a.getAttribute('data-k'), ss, se;
    if (k) { try { ss = a.selectionStart; se = a.selectionEnd; } catch (e) { /* not a text field */ } }
    fn();
    if (k) {
      var el = document.querySelector('[data-k="' + k + '"]');
      if (el && el !== document.activeElement) { el.focus({ preventScroll: true }); try { el.setSelectionRange(ss, se); } catch (e) { /* ignore */ } }
    }
  }
  function renderAll(passive) {
    if (!st) return;
    var a = document.activeElement;
    if (passive && a && a.tagName === 'SELECT') return; // do not close a dropdown someone is using
    keepFocus(function () {
      renderChrome(); renderHelp();
      var views = { focal: renderFocal, map: renderMap, staff: renderStaff, summary: renderSummary, admin: renderAdmin };
      var allowed = tabsFor().map(function (t) { return t[0]; });
      if (allowed.indexOf(ui.view) < 0) ui.view = allowed[0];
      ['focal', 'map', 'staff', 'summary', 'admin'].forEach(function (v) { $('v-' + v).hidden = v !== ui.view; });
      if (passive && ui.view === 'admin' && $('v-admin').innerHTML) return;
      views[ui.view]();
    });
  }
  function tabsFor() {
    var t = [];
    if (canCall()) t.push(['focal', 'Focal points']);
    t.push(['map', 'Map']);
    if (canCall()) t.push(['staff', 'Staff list']);
    t.push(['summary', 'Summary']);
    if (isAdmin()) t.push(['admin', 'Admin']);
    return t;
  }
  function renderChrome() {
    $('tabs').innerHTML = tabsFor().map(function (t) { return '<button type="button" data-act="view" data-v="' + t[0] + '"' + (ui.view === t[0] ? ' aria-current="page"' : '') + '>' + t[1] + '</button>'; }).join('');
    $('meBtn').textContent = me.name;
    $('clock').textContent = S.fmtFull(nowMs()) + ' Maldives time';
    $('demoBanner').hidden = !cfg.demo;
    setConn();
    var m = $('meMenu'); m.hidden = !ui.meMenu;
    if (ui.meMenu && !m.innerHTML) {
      m.innerHTML = '<div><b>' + esc(me.name) + '</b> <span class="muted">' + esc(me.username) + ' · ' + esc(me.role) + '</span></div>' +
        '<label class="field"><span>Current password</span><input class="txt" type="password" id="pwCur" autocomplete="current-password"></label>' +
        '<label class="field"><span>New password (8 or more characters)</span><input class="txt" type="password" id="pwNew" autocomplete="new-password"></label>' +
        '<button class="btn" data-act="pw-save">Change password</button><button class="btn" data-act="logout">Sign out</button>';
    }
    if (!ui.meMenu) m.innerHTML = '';
  }

  // ---------- Help needed: top of every screen ----------
  function escCard(e) {
    var a = D.area[e.area_key] || { name: '?', kind: 'island' };
    var resolved = e.status === 'resolved';
    var head = (e.level === 'urgent' ? 'Urgent' : 'Help needed') + (e.status === 'handling' ? ' · being handled' : resolved ? ' · resolved' : '');
    var from = e.source === 'staff' ? (e.person ? e.person + ' (staff list)' : 'A staff member (staff list)') : (e.person ? 'reported by ' + e.person : '');
    var meta = 'Raised ' + T(e.opened_at) + ' by ' + esc(e.opened_by || '') +
      (e.handling_at ? ' · being handled by ' + esc(e.handling_by) + ' since ' + T(e.handling_at) : '') +
      (resolved ? ' · resolved by ' + esc(e.resolved_by) + ' ' + T(e.resolved_at) : '');
    var acts = '';
    if (canCall() && !resolved) {
      acts = '<div class="acts noprint">' + (e.status === 'open' ? '<button class="btn" data-act="esc" data-id="' + e.id + '" data-status="handling">Being handled</button>' : '') +
        '<button class="btn" data-act="esc" data-id="' + e.id + '" data-status="resolved">Resolved</button></div>';
    }
    return '<div class="esc' + (resolved ? ' resolved' : '') + '"><div><b class="lvl">' + head + '</b><div class="what">' + esc(areaFull(a)) + (from ? ' <span class="muted small">' + esc(from) + '</span>' : '') + '</div></div>' + acts +
      (e.note ? '<div class="note">' + esc(e.note) + '</div>' : '') + '<div class="note muted small">' + meta + '</div></div>';
  }
  function renderHelp() {
    $('help').innerHTML = st.escalations.filter(function (e) { return e.status !== 'resolved'; }).map(escCard).join('');
  }

  // ---------- weather alerts ----------
  function alertCard(al, withActions) {
    var phase = S.alertPhase(al, nowMs());
    var when = phase === 'active' ? 'In force until ' + T(al.ends_at) : phase === 'upcoming' ? 'Starts ' + T(al.starts_at) + ', until ' + T(al.ends_at) : 'Ended ' + S.fmtFull(al.ends_at);
    return '<div class="alert' + (phase === 'ended' ? ' ended' : '') + '" data-l="' + al.level + '"><h3>' + LEVEL[al.level] + ' warning' + (phase === 'ended' ? ' (ended)' : phase === 'upcoming' ? ' (not yet in force)' : '') + ': ' + esc(al.area || al.atolls.map(atollName).join(', ')) + '</h3>' +
      '<div><b>' + when + '</b> · from ' + S.fmtFull(al.starts_at) + (al.issued_at ? ' · issued ' + S.fmtFull(al.issued_at) : '') + '</div>' +
      (al.details ? '<div>' + esc(al.details) + '</div>' : '') +
      '<div class="muted small">Source: ' + esc(al.source) + '. Typed in by hand, not a live feed. Entered by ' + esc(al.entered_by || '') + ' at ' + S.fmtFull(al.entered_at) +
      (al.updated_at ? ', edited by ' + esc(al.updated_by) + ' at ' + S.fmtFull(al.updated_at) : '') + (al.ended_at ? ', ended by ' + esc(al.ended_by) + ' at ' + S.fmtFull(al.ended_at) : '') +
      '. <a href="' + esc(cfg.metUrl) + '" target="_blank" rel="noopener noreferrer">Check the Met Service</a></div>' +
      (withActions ? '<div class="noprint"><button class="btn sm" data-act="alert-edit" data-id="' + al.id + '">Edit or extend</button> ' + (phase !== 'ended' ? '<button class="btn sm danger" data-act="alert-end" data-id="' + al.id + '">End now</button>' : '') + '</div>' : '') + '</div>';
  }
  function alertsHtml() {
    var now = nowMs();
    var live = st.alerts.filter(function (a) { return S.alertPhase(a, now) !== 'ended'; });
    if (!live.length) return '<div class="alert"><div class="muted">No weather warning is entered as in force. Warnings here are typed in by hand. <a href="' + esc(cfg.metUrl) + '" target="_blank" rel="noopener noreferrer">Check the Met Service</a></div></div>';
    return live.map(function (a) { return alertCard(a, false); }).join('');
  }

  // ---------- focal point rows ----------
  function callerSelect(act, attrs, current) {
    var opts = '';
    var seen = false;
    st.users.forEach(function (u) {
      if (!u.on_calls) return;
      var o = D.officers[u.id] || { open: 0 };
      if (u.id === current) seen = true;
      opts += '<option value="' + u.id + '"' + (u.id === current ? ' selected' : '') + '>' + esc(u.name) + ' (' + o.open + ' open)</option>';
    });
    if (!seen) opts = '<option value="" selected>' + (current && D.user[current] ? esc(D.user[current].name) + ' (not on call team)' : 'No officer yet') + '</option>' + opts;
    return '<select class="sel" data-act="' + act + '" ' + attrs + ' aria-label="Caller">' + opts + '</select>';
  }
  function sitChip(s) { return s ? '<span class="chip ' + s.situation + '">' + SIT[s.situation] + ' ' + T(s.at) + '</span>' : '<span class="chip none">No report yet</span>'; }
  function draft(k, fallback) { return ui.drafts[k] != null ? ui.drafts[k] : fallback || ''; }
  function focalRow(r) {
    var f = r.f, a = r.a, k = f.id;
    var chips = '';
    if (a.kind !== 'regional' && a.priority !== 'normal') chips += '<span class="chip ' + a.priority + '">' + PRI[a.priority] + '</span>';
    if (!f.confirmed) chips += canCall() ? '<button class="chip tag" data-act="f-confirm" data-fid="' + k + '" title="Tap once HR has confirmed this is the right person">to confirm, tap to tick</button>' : '<span class="chip tag">to confirm</span>';
    if (f.left) chips += '<span class="chip tag">not in latest workbook</span>';
    var cl = D.closest[a.key];
    var html = '<div class="frow' + (r.help ? ' helpopen' : '') + '" data-s="' + r.st.state + '" id="f' + k + '">' +
      '<div class="fmain"><div class="who"><b>' + esc(f.name) + '</b><div class="sub"><span>' + esc(f.job_title) + '</span><span>·</span><b>' + esc(areaFull(a)) + '</b>' + chips + '</div></div>' +
      (canCall() && f.mobile ? '<a class="tel" href="' + telHref(f.mobile) + '" aria-label="Call ' + esc(f.name) + '">' + PHONE + esc(f.mobile) + '</a>' : '') + '</div>' +
      '<div class="fstate">' + esc(S.statusLine(r.p, r.st, D.now)) + '</div>' +
      '<div class="sub muted small">' + sitChip(f.report) + (f.report && f.report.note ? ' ' + esc(f.report.note) : '') +
      (cl ? ' · Storm track closest ' + S.fmtDay(cl.t) + ', about ' + Math.round(cl.km) + ' km' : '') + '</div>';
    if (canCall()) {
      html += '<div class="fact noprint"><button class="btn out r" data-act="reached" data-fid="' + k + '" aria-pressed="' + (ui.sit === k) + '">Reached</button>' +
        '<button class="btn out n" data-act="noanswer" data-fid="' + k + '">No answer</button>' +
        callerSelect('fcaller', 'data-fid="' + k + '"', r.callerId) +
        '<button class="btn" data-act="more" data-fid="' + k + '" aria-expanded="' + (ui.more === k) + '">History</button></div>';
      if (ui.sit === k) {
        html += '<div class="sit"><b>What did they report for ' + esc(areaLabel(a)) + '?</b>' +
          '<input class="txt" data-k="fn-' + k + '" data-draft maxlength="500" placeholder="Note (optional)" aria-label="Note" value="' + esc(draft('fn-' + k)) + '">' +
          '<div class="sitbtns">' + Object.keys(SIT).map(function (s) { return '<button data-act="sit" data-fid="' + k + '" data-s="' + s + '">' + SIT[s] + '</button>'; }).join('') + '</div>' +
          '<button class="linkbtn" data-act="sit" data-fid="' + k + '" data-s="">Reached, but did not get a situation report</button></div>';
      }
    }
    if (ui.more === k) {
      html += '<div class="more"><ul class="hist">' + (f.history.length ? f.history.map(function (h) {
        var ar = D.area[h.area_key];
        return '<li class="' + (h.void ? 'void' : '') + '"><b>' + T(h.at) + '</b><span>' + (h.outcome === 'reached' ? 'Reached' : 'No answer') + (h.situation ? ' · ' + SIT[h.situation] : '') + '</span>' +
          '<span class="muted">by ' + esc(h.by) + (ar && ar.key !== a.key ? ' · ' + esc(areaLabel(ar)) : '') + '</span>' + (h.note ? '<span>' + esc(h.note) + '</span>' : '') +
          (!h.void && canCall() && (h.by_id === me.id || isAdmin()) ? '<button class="linkbtn" data-act="void" data-id="' + h.id + '">Mark as a mistake</button>' : '') + (h.void ? '<span>(mistake)</span>' : '') + '</li>';
      }).join('') : '<li class="muted">No calls recorded yet.</li>') + '</ul><div class="muted small">' + esc(f.reason || '') + (f.confirmed && f.confirmed_by ? ' · confirmed by ' + esc(f.confirmed_by) : '') + '</div></div>';
    }
    return html + '</div>';
  }
  function rowsFor(filter) {
    return D.rows.filter(function (r) { return filter === 'all' || r.callerId === (filter === 'mine' ? me.id : Number(filter)); });
  }
  function filterSeg(current, act) {
    return '<div class="seg noprint" role="group" aria-label="Whose calls">' +
      (me.on_calls ? '<button data-act="' + act + '" data-f="mine" aria-pressed="' + (current === 'mine') + '">Mine</button>' : '') +
      '<button data-act="' + act + '" data-f="all" aria-pressed="' + (current === 'all') + '">Everyone</button></div>';
  }

  // ---------- screen 1: focal points ----------
  function renderFocal() {
    var el = $('v-focal');
    if (!st.imported) { el.innerHTML = alertsHtml() + '<div class="card"><h2>No staff imported yet</h2><p>An admin needs to upload the two workbooks under Admin.</p></div>'; return; }
    var t = D.tot, sp = D.staff;
    var html = alertsHtml();
    html += '<section class="tiles" aria-label="Progress">' +
      '<div class="tile wide"><b class="num">' + t.inWindow + ' of ' + t.clock + '</b><span>focal points on the clock reached in their window</span><div class="bar"><i class="s" style="width:' + (t.clock ? 100 * t.inWindow / t.clock : 0) + '%"></i></div></div>' +
      '<div class="tile amber"><b class="num">' + t.late + '</b><span>Due or overdue</span></div>' +
      '<div class="tile amber"><b class="num">' + t.noanswer + '</b><span>No answer, retry</span></div>' +
      '<div class="tile"><b class="num">' + t.onceDone + ' of ' + t.once + '</b><span>One-check islands done</span></div>' +
      '<div class="tile quiet"><b class="num">' + sp.reached + ' of ' + sp.total + '</b><span>Staff list, in your own time</span></div></section>';
    html += '<section><div class="sec-h"><h2>HR callers</h2>' + filterSeg(ui.filter, 'filter') + '<span class="muted small">Tap a name to see that person\'s calls.</span></div><div class="callers" style="margin-top:8px">' +
      st.users.filter(function (u) { return u.on_calls; }).map(function (u) {
        var o = D.officers[u.id];
        return '<button class="ccard" data-act="filter" data-f="' + u.id + '" aria-pressed="' + (String(ui.filter) === String(u.id) || (ui.filter === 'mine' && u.id === me.id)) + '"><b>' + esc(u.name) + '</b><span class="num">' + o.ok + ' / ' + o.total + ' reached · ' + o.open + ' open</span><div class="bar"><i class="s" style="width:' + (o.total ? 100 * o.ok / o.total : 0) + '%"></i></div></button>';
      }).join('') + '</div></section>';
    var rows = rowsFor(ui.filter);
    var who = ui.filter === 'mine' ? 'your list' : ui.filter === 'all' ? 'everyone' : esc((D.user[ui.filter] || {}).name || '') + '\'s list';
    html += '<section><div class="sec-h"><h2>Call now</h2><span class="muted small">' + rows.length + ' calls, ' + who + ', most urgent first</span></div><div class="flist" style="margin-top:8px">' +
      (rows.length ? rows.map(focalRow).join('') : '<div class="card muted">No focal points here. Switch to Everyone to see the whole list.</div>') + '</div></section>';
    html += '<div class="sec-h"><h2>By region</h2><span class="muted small">Tap an island for its priority, clock, note, officer and focal points.</span></div>';
    st.regions.forEach(function (rg) { html += regionHtml(rg); });
    el.innerHTML = html;
  }
  function areaVisible(a) {
    if (ui.filter === 'all') return true;
    var id = ui.filter === 'mine' ? me.id : Number(ui.filter);
    return a.officer_id === id || D.rows.some(function (r) { return r.a.key === a.key && r.callerId === id; });
  }
  function regionHtml(rg) {
    var areas = st.areas.filter(function (a) { return a.region === rg.name; });
    var shown = areas.filter(areaVisible);
    if (!shown.length) return '';
    var staff = areas.reduce(function (n, a) { return n + a.staff.total; }, 0);
    var rm = areas.filter(function (a) { return a.kind === 'regional'; })[0];
    var k = 'rn-' + rg.key;
    return '<section class="region"><div class="rhead"><div><h2>' + esc(rg.name) + '</h2><div class="muted small">' + staff + ' staff · ' + areas.filter(function (a) { return a.kind === 'island'; }).length + ' islands' +
      (rm ? ' · regional management: ' + (rm.situation ? SIT[rm.situation.situation] + ' ' + T(rm.situation.at) : 'no report yet') : '') + '</div></div>' +
      '<label class="field"><span>Region note' + (rg.note_at ? ' · ' + esc(rg.note_by || '') + ' ' + T(rg.note_at) : '') + '</span>' +
      (canCall() ? '<input class="txt" data-act="region-note" data-key="' + rg.key + '" data-k="' + k + '" data-draft maxlength="500" placeholder="Note for the whole region" value="' + esc(draft(k, rg.note)) + '">' : '<div>' + esc(rg.note || 'None') + '</div>') + '</label></div>' +
      shown.map(areaRow).join('') + '</section>';
  }
  function areaRow(a) {
    var open = ui.openArea === a.key;
    var fs = st.focals.filter(function (f) { return f.area_key === a.key; });
    var officer = D.user[a.officer_id];
    var html = '<div class="irow" data-p="' + (a.kind === 'regional' ? 'normal' : a.priority) + '"><button class="ihead" data-act="area-open" data-key="' + a.key + '" aria-expanded="' + open + '">' +
      '<b>' + esc(areaFull(a)) + '</b><span class="muted small num">' + a.staff.total + ' staff</span>' +
      (a.kind !== 'regional' && a.priority !== 'normal' ? '<span class="chip ' + a.priority + '">' + PRI[a.priority] + '</span>' : '') + sitChip(a.situation) +
      (a.check_location ? '<span class="chip tag">check location: ' + a.check_location + '</span>' : '') +
      '<span class="muted small">' + (officer ? esc(officer.name) : 'no officer') + ' calls ' + esc(fs.filter(function (f) { return !f.backup; }).map(function (f) { return f.name; }).join(', ') || 'nobody yet') + '</span>' +
      (a.note ? '<span class="small">Note: ' + esc(a.note) + '</span>' : '') + '</button>';
    if (open && canCall()) {
      var nk = 'an-' + a.key;
      var onClock = a.interval_h > 0 && (a.kind === 'regional' || a.priority !== 'normal');
      html += '<div class="idetail"><label class="field"><span>Officer (hands over the calls and its staff list)</span>' + callerSelect('area-officer', 'data-key="' + a.key + '"', a.officer_id) + '</label>' +
        (a.kind === 'regional' ? '' : '<div class="field"><span>HR priority (set by HR, separate from the weather warning)</span><div class="seg" role="group">' + Object.keys(PRI).map(function (p) { return '<button data-act="area-priority" data-key="' + a.key + '" data-p="' + p + '" aria-pressed="' + (a.priority === p) + '">' + PRI[p] + '</button>'; }).join('') + '</div></div>') +
        '<label class="field"><span>Call again every' + (onClock ? '' : ' (applies when Watch or High)') + '</span><select class="sel" data-act="area-interval" data-key="' + a.key + '">' +
        [[1, '1 hour'], [2, '2 hours'], [4, '4 hours'], [0, 'Off (one check)']].map(function (o) { return '<option value="' + o[0] + '"' + (a.interval_h === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
        '<label class="field wide"><span>' + (a.kind === 'regional' ? 'Note' : 'Island note') + (a.note_at ? ' · ' + esc(a.note_by || 'set at import') + ' ' + T(a.note_at) : '') + '</span><input class="txt" data-act="area-note" data-key="' + a.key + '" data-k="' + nk + '" data-draft maxlength="500" value="' + esc(draft(nk, a.note)) + '"></label>' +
        '<div class="fman"><span class="muted small">Focal points</span>' + fs.map(function (f) {
          return '<div class="fp"><b>' + esc(f.name) + '</b><span class="muted small">' + esc(f.job_title) + '</span>' + (f.backup ? '<span class="chip tag">backup</span>' : '') +
            (f.confirmed ? '<span class="chip fine">confirmed</span>' : '<span class="chip tag">to confirm</span>') + '<span class="muted small">' + esc(f.reason || '') + '</span><span class="right"></span>' +
            (f.confirmed ? '' : '<button class="btn sm primary" data-act="f-confirm" data-fid="' + f.id + '">Confirm</button>') +
            '<button class="btn sm" data-act="f-swap" data-fid="' + f.id + '" data-key="' + a.key + '">Swap</button>' +
            '<button class="btn sm" data-act="f-backup" data-fid="' + f.id + '" data-b="' + (f.backup ? 0 : 1) + '">' + (f.backup ? 'Make main' : 'Make backup') + '</button>' +
            '<button class="btn sm" data-act="f-remove" data-fid="' + f.id + '">Remove</button></div>';
        }).join('') + '<div><button class="btn sm" data-act="f-add" data-key="' + a.key + '">Add a focal point</button></div></div>';
      if (ui.pick && ui.pick.area === a.key) html += pickHtml(a, fs);
      html += '<div class="fman muted small">Staff list here: ' + a.staff.reached + ' of ' + a.staff.total + ' reached, ' + a.staff.safe + ' safe' + (a.staff.affected ? ', ' + a.staff.affected + ' affected but safe' : '') + '.' +
        (a.log.length ? '<br>Recent changes: ' + a.log.map(logLine).join(' · ') : '') + '</div></div>';
    }
    return html + '</div>';
  }
  function logLine(l) {
    var d = l.detail || {}, what = l.type;
    if (l.type === 'area.handover') what = 'handed from ' + d.from + ' to ' + d.to;
    else if (l.type === 'focal.handover') what = 'one call handed from ' + d.from + ' to ' + d.to;
    else if (l.type === 'area.priority') what = 'priority ' + PRI[d.from] + ' to ' + PRI[d.to];
    else if (l.type === 'area.clock') what = 'clock ' + (d.from || 'off') + ' h to ' + (d.to || 'off') + ' h';
    else if (l.type === 'area.note') what = 'note changed';
    else if (l.type === 'focal.swap') what = 'focal point swapped';
    else if (l.type === 'focal.add') what = 'focal point added';
    else if (l.type === 'focal.remove') what = 'focal point removed';
    else if (l.type.indexOf('escalation.') === 0) what = 'help item marked ' + l.type.split('.')[1];
    return esc(what) + ' (' + esc(l.by || '') + ', ' + T(l.at) + ')';
  }
  function pickHtml(a, fs) {
    var q = draft('pick').toLowerCase().trim();
    var have = {}; fs.forEach(function (f) { have[f.uid] = 1; });
    var list = (st.staff || []).filter(function (s) { return !have[s.uid] && (q ? (s.name + ' ' + s.uid + ' ' + (D.area[s.area_key] || {}).name).toLowerCase().indexOf(q) >= 0 : s.area_key === a.key); }).slice(0, 8);
    return '<div class="pick"><b>' + (ui.pick.replace ? 'Swap for' : 'Add') + ': pick someone from the staff list</b>' +
      '<input class="txt" data-k="pick" data-draft data-act="pick-q" placeholder="Type a name, staff number or island" value="' + esc(draft('pick')) + '">' +
      '<ul>' + (list.length ? list.map(function (s) { return '<li><span><b>' + esc(s.name) + '</b> <span class="muted small">' + esc(s.job_title) + ' · ' + esc(areaLabel(D.area[s.area_key] || { name: '', kind: 'island' })) + '</span></span><button class="btn sm primary" data-act="pick" data-uid="' + esc(s.uid) + '">Choose</button></li>'; }).join('') : '<li class="muted">No match.</li>') +
      '</ul><div><button class="btn sm" data-act="pick-cancel">Cancel</button></div></div>';
  }

  // ---------- screen 2: map ----------
  var map = null, layers = null, mapFitted = false, dots = {};
  var SITCOL = { fine: '#2fbf7f', watching: '#f0a830', help: '#e5383b', urgent: '#e5383b' };
  var LEVELCOL = { white: '#c9d0e6', yellow: '#f2c200', orange: '#f07a12', red: '#dc3545' };
  function initMap() {
    map = L.map('map', { zoomControl: true, minZoom: 5, maxZoom: 14 }).setView([3.2, 73.2], 7);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener noreferrer">Leaflet</a>');
    if (cfg.tileUrl) L.tileLayer(cfg.tileUrl, { attribution: cfg.tileAttribution, maxZoom: 14 }).addTo(map);
    else map.attributionControl.addAttribution('No background map configured');
    var zoomClass = function () { map.getContainer().classList.toggle('lowzoom', map.getZoom() < 8); };
    map.on('zoomend', zoomClass); zoomClass();
    layers = { warn: L.layerGroup().addTo(map), track: L.layerGroup().addTo(map), storm: L.layerGroup().addTo(map), dots: L.layerGroup().addTo(map) };
  }
  function areaPopup(a) {
    var rows = D.rows.filter(function (r) { return r.a.key === a.key; });
    var officer = D.user[a.officer_id];
    var cl = D.closest[a.key], pos = st.track && ui.sliderT != null ? S.trackAt(st.track.points, ui.sliderT) : null;
    var html = '<div class="popup"><h4>' + esc(areaFull(a)) + '</h4><p>' + a.staff.total + ' staff · HR priority ' + PRI[a.priority] + (D.warnAtolls[a.atoll] ? ' · inside a ' + LEVEL[D.warnAtolls[a.atoll]].toLowerCase() + ' warning area' : '') + '</p>' +
      '<p>' + sitChip(a.situation) + (a.situation && a.situation.note ? ' ' + esc(a.situation.note) : '') + '</p>' +
      '<p class="muted small">Officer: ' + esc(officer ? officer.name : 'none') + (a.note ? ' · Note: ' + esc(a.note) : '') + '</p>' +
      (cl ? '<p class="muted small">Storm track closest ' + S.fmtDay(cl.t) + ', about ' + Math.round(cl.km) + ' km' + (pos ? ' · ' + Math.round(S.haversineKm(a.lat, a.lon, pos.lat, pos.lon)) + ' km from the centre at ' + S.fmtDay(ui.sliderT) : '') + '</p>' : '');
    html += rows.length ? rows.map(focalRow).join('') : '<p class="muted">No focal point set for this island.</p>';
    return html + '</div>';
  }
  function renderMap() {
    var grid = $('mapgrid'); grid.setAttribute('data-t', ui.mapTab);
    Array.prototype.forEach.call(document.querySelectorAll('[data-act="map-tab"]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-t') === ui.mapTab)); });
    // right-hand list: same Call now list as the home screen
    var rows = rowsFor(canCall() ? ui.filter : 'all');
    $('maplist').innerHTML = '<div class="sec-h"><h2>Call now</h2>' + (canCall() ? filterSeg(ui.filter, 'filter') : '') + '<span class="muted small">' + rows.length + ' calls</span></div>' +
      (rows.length ? rows.map(focalRow).join('') : '<div class="card muted">Nothing here.</div>');
    $('mapAlerts').innerHTML = alertsHtml();
    if (typeof L === 'undefined') { $('map').textContent = 'The map could not load.'; return; }
    var visible = $('map').offsetParent !== null;
    if (!map) { if (!visible) return; initMap(); }
    if (visible) map.invalidateSize();
    layers.warn.clearLayers(); layers.track.clearLayers();
    // warning areas: approximate atoll outlines for alerts in force
    D.activeAlerts.forEach(function (al) {
      al.atolls.forEach(function (c) {
        var at = cfg.atolls[c]; if (!at) return;
        L.rectangle([[at.box[0], at.box[1]], [at.box[2], at.box[3]]], { color: LEVELCOL[al.level], weight: 2, dashArray: '6 5', fillColor: LEVELCOL[al.level], fillOpacity: 0.14, interactive: false }).addTo(layers.warn);
      });
    });
    var pts = [], seen = {};
    st.areas.forEach(function (a) {
      if (a.lat == null) return;
      var lat = a.lat, lon = a.lon + (a.same_as ? 0.035 : 0);
      var help = D.help[a.key];
      var fill = help ? SITCOL.help : a.situation ? SITCOL[a.situation.situation] : '#8f9bbd';
      var ring = a.priority === 'high' ? { color: '#ff7a3a', weight: 5, dashArray: null } : a.priority === 'watch' ? { color: '#f5b84a', weight: 3, dashArray: '4 3' } : { color: '#0a1130', weight: 1, dashArray: null };
      var m = dots[a.key];
      if (!m) {
        m = dots[a.key] = L.circleMarker([lat, lon], { fillOpacity: 1 }).addTo(layers.dots);
        m.bindPopup(function () { return areaPopup(D.area[a.key]); }, { maxWidth: 360, minWidth: 260 });
      }
      seen[a.key] = 1;
      m.setLatLng([lat, lon]); m.setRadius(a.staff.total >= 9 ? 9 : 7); m.setStyle(Object.assign({ fillColor: fill }, ring));
      var perm = a.priority !== 'normal' || !!help;
      if (m._perm !== perm) {
        m.unbindTooltip();
        m.bindTooltip(esc(areaLabel(a)), perm ? { permanent: true, direction: 'right', offset: [10, 0], className: 'maplabel perm' } : { direction: 'right', offset: [8, 0], className: 'maplabel' });
        m._perm = perm;
      }
      if (m.isPopupOpen()) m.getPopup().setContent(areaPopup(a));
      pts.push([lat, lon]);
    });
    Object.keys(dots).forEach(function (k) { if (!seen[k]) { layers.dots.removeLayer(dots[k]); delete dots[k]; } });
    if (!mapFitted && pts.length && visible) { map.fitBounds(pts, { padding: [24, 24] }); mapFitted = true; }
    renderTrack();
    $('legend').innerHTML = '<span><i style="background:#8f9bbd"></i>No report yet</span><span><i style="background:#2fbf7f"></i>All fine</span><span><i style="background:#f0a830"></i>Watching</span><span><i style="background:#e5383b"></i>Help needed or urgent</span>' +
      '<span><i class="ring"></i>HR priority High</span><span><i class="ring w"></i>Watch</span><span><i class="box"></i>Warning area in force (approximate atoll outline)</span>' +
      (st.track ? '<span>Track: ' + esc(st.track.source) + (st.track.issued ? ', issued ' + esc(st.track.issued) : '') + '. Entered by ' + esc(st.track.entered_by) + ' at ' + S.fmtFull(st.track.entered_at) + '. Typed in by hand, not live.</span>' : '') +
      (st.track && trackHasEstimates() ? '<span><b>Wind rings: Estimated, not an official warning.</b></span>' : st.track && trackHasRadii() ? '<span>Wind rings as given in the bulletin.</span>' : '');
  }
  function trackHasRadii() { return st.track.points.some(function (p) { return p.radii; }); }
  function trackHasEstimates() { return st.track.estimate && st.track.points.some(function (p) { return !p.radii && S.toKt(p.wind, st.track.wind_unit) > 34; }); }
  function renderTrack() {
    var sl = $('slider');
    if (!st.track) { layers.storm.clearLayers(); sl.innerHTML = '<span class="muted">No forecast track entered. The map shows islands, priorities and warning areas only.</span>'; ui.sliderT = null; return; }
    var pts = st.track.points, t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    if (ui.sliderT == null || ui.sliderT < t0 || ui.sliderT > t1) ui.sliderT = Math.min(t1, Math.max(t0, nowMs()));
    L.polyline(pts.map(function (p) { return [p.lat, p.lon]; }), { color: '#ffffff', weight: 5, opacity: 0.9, interactive: false }).addTo(layers.track);
    L.polyline(pts.map(function (p) { return [p.lat, p.lon]; }), { color: '#101a3d', weight: 2, dashArray: '6 6', interactive: false }).addTo(layers.track);
    pts.forEach(function (p) {
      L.circleMarker([p.lat, p.lon], { radius: 4, color: '#101a3d', weight: 2, fillColor: '#fff', fillOpacity: 1 }).addTo(layers.track)
        .bindTooltip(S.fmtDay(p.t) + ' · ' + esc(p.cls || '') + ' · ' + p.wind + ' ' + unitLabel(), { direction: 'top', className: 'maplabel' });
    });
    if (!sl.querySelector('input')) {
      sl.innerHTML = '<button class="btn sm" data-act="play">Play</button><button class="btn sm" data-act="track-now">Now</button><input type="range" id="trackRange" aria-label="Forecast time" step="600000"><b id="trackTime" class="num"></b>';
      $('trackRange').addEventListener('input', function () { ui.sliderT = Number(this.value); drawStorm(); });
    }
    var r = $('trackRange'); r.min = t0; r.max = t1; r.value = ui.sliderT;
    drawStorm();
  }
  function unitLabel() { return { kt: 'kt', kmh: 'km/h', mph: 'mph' }[st.track.wind_unit] || ''; }
  function drawStorm() {
    layers.storm.clearLayers();
    var p = S.trackAt(st.track.points, ui.sliderT); if (!p) return;
    var radii = p.radii, est = false;
    if (!radii && st.track.estimate) { radii = S.estimatedRadiiKm(S.toKt(p.wind, st.track.wind_unit)); est = true; }
    if (radii) Object.keys(radii).forEach(function (k) {
      L.circle([p.lat, p.lon], { radius: radii[k] * 1000, color: '#101a3d', weight: 1.5, dashArray: est ? '3 5' : null, fillColor: '#6f7fb8', fillOpacity: 0.12, interactive: false }).addTo(layers.storm);
    });
    L.circleMarker([p.lat, p.lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#101a3d', fillOpacity: 1 }).addTo(layers.storm)
      .bindTooltip(esc(p.cls || 'Storm centre') + ' · ' + Math.round(p.wind) + ' ' + unitLabel() + (p.between ? ' (between entered points)' : ''), { permanent: true, direction: 'top', offset: [0, -10], className: 'stormlabel' });
    $('trackTime').textContent = S.fmtDay(ui.sliderT) + ' Maldives time' + (Math.abs(ui.sliderT - nowMs()) < 15 * 60000 ? ' (now)' : '');
    var r = $('trackRange'); if (r && Number(r.value) !== ui.sliderT) r.value = ui.sliderT;
  }

  // ---------- screen 3: staff list ----------
  function renderStaff() {
    var el = $('v-staff');
    var q = draft('sq').toLowerCase().trim();
    var list = (st.staff || []).filter(function (s) {
      var a = D.area[s.area_key] || {};
      if (ui.staffWho === 'mine' && a.officer_id !== me.id) return false;
      if (ui.staffShow === 'notcalled' && s.contact) return false;
      if (ui.staffShow === 'noanswer' && s.contact !== 'noanswer') return false;
      if (ui.staffShow === 'unknown' && s.welfare) return false;
      if (q && (s.name + ' ' + s.uid + ' ' + (a.name || '') + ' ' + s.job_title).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var order = {}; st.areas.forEach(function (a, i) { order[a.key] = i; });
    list.sort(function (x, y) { return order[x.area_key] - order[y.area_key] || x.name.localeCompare(y.name); });
    var done = list.filter(function (s) { return s.contact === 'reached'; }).length;
    var html = '<div class="tools"><div class="seg" role="group">' + (me.on_calls ? '<button data-act="staff-who" data-f="mine" aria-pressed="' + (ui.staffWho === 'mine') + '">Mine</button>' : '') +
      '<button data-act="staff-who" data-f="all" aria-pressed="' + (ui.staffWho === 'all') + '">Everyone</button></div>' +
      '<input class="txt" type="search" data-k="sq" data-draft data-act="staff-q" placeholder="Search name, staff number or island" value="' + esc(draft('sq')) + '">' +
      '<select class="sel" data-act="staff-show" aria-label="Show">' + [['all', 'Show all'], ['notcalled', 'Not called yet'], ['noanswer', 'No answer'], ['unknown', 'Welfare not known']].map(function (o) { return '<option value="' + o[0] + '"' + (ui.staffShow === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
      '<div class="muted small">Work through this in your own time. ' + done + ' of ' + list.length + ' reached in this view. Nothing here is on a timer.</div>';
    var last = null;
    list.forEach(function (s) {
      var a = D.area[s.area_key] || { name: '', kind: 'island', staff: {} };
      if (s.area_key !== last) {
        last = s.area_key;
        html += '<div class="ghead"><span>' + esc(areaFull(a)) + '</span><span class="muted small">' + a.staff.reached + ' of ' + a.staff.total + ' reached · ' + esc((D.user[a.officer_id] || {}).name || 'no officer') + '</span></div>';
      }
      var nk = 'sn-' + s.uid;
      html += '<div class="srow" data-w="' + (s.welfare || '') + '"><div class="who"><b>' + esc(s.name) + '</b><div class="sub"><span>' + esc(s.job_title) + '</span><span class="muted">' + esc(s.uid) + '</span>' +
        (s.check_location ? '<span class="chip tag" title="' + esc(s.check_location) + '">check location: ' + esc(s.check_location.replace('Unit in the master says ', 'master says ')) + '</span>' : '') +
        (s.at ? '<span class="muted">updated ' + T(s.at) + ' by ' + esc(s.by) + '</span>' : '') + '</div></div>' +
        '<a class="tel" href="' + telHref(s.mobile) + '" aria-label="Call ' + esc(s.name) + '">' + PHONE + esc(s.mobile) + '</a>' +
        '<div class="seg" role="group" aria-label="Contact">' + [['reached', 'Reached'], ['noanswer', 'No answer']].map(function (o) { return '<button data-act="s-contact" data-uid="' + esc(s.uid) + '" data-v="' + o[0] + '" aria-pressed="' + (s.contact === o[0]) + '">' + o[1] + '</button>'; }).join('') + '</div>' +
        '<div class="wn"><div class="seg" role="group" aria-label="Welfare">' + Object.keys(WEL).map(function (w) { return '<button data-act="s-welfare" data-uid="' + esc(s.uid) + '" data-v="' + w + '" aria-pressed="' + (s.welfare === w) + '">' + WEL[w] + '</button>'; }).join('') + '</div>' +
        '<input class="txt" data-act="s-note" data-uid="' + esc(s.uid) + '" data-k="' + nk + '" data-draft maxlength="500" placeholder="Note" aria-label="Note for ' + esc(s.name) + '" value="' + esc(draft(nk, s.note)) + '"></div></div>';
    });
    if (!list.length) html += '<div class="card muted">Nobody matches.</div>';
    el.innerHTML = html;
  }

  // ---------- screen 4: summary ----------
  function renderSummary() {
    var el = $('v-summary'), t = D.tot, sp = D.staff, now = nowMs();
    var bySit = { urgent: [], help: [], watching: [], fine: [], none: [] };
    st.areas.forEach(function (a) { if (a.kind === 'regional') return; bySit[a.situation ? a.situation.situation : 'none'].push(a); });
    var open = st.escalations.filter(function (e) { return e.status !== 'resolved'; });
    var late = D.rows.filter(function (r) { return r.p.onClock && !r.st.inWindow; });
    var html = '<div class="card"><div class="sec-h"><h2>Cyclone Kaani staff check: summary</h2><span class="right noprint"><button class="btn" data-act="print">Print</button> <a class="btn" href="/api/calls.csv" download style="display:inline-flex;align-items:center;text-decoration:none">Download call log (CSV)</a></span></div>' +
      '<div class="muted">Generated ' + S.fmtFull(now) + ' Maldives time, for ' + esc(me.name) + '. No phone numbers on this page.</div></div>';
    html += '<div class="card"><h2>Weather warnings</h2>' + alertsHtml() + '<div class="muted small">An official warning for an area, HR\'s own priority for an island, and what staff have reported are three separate things. A warning does not mean anyone needs help.</div></div>';
    html += '<div class="card"><h2>Focal points</h2><div class="grid2"><div><b class="num" style="font-size:22px">' + t.inWindow + ' of ' + t.clock + '</b><br>on the clock and reached inside their window</div>' +
      '<div><b class="num" style="font-size:22px">' + t.onceDone + ' of ' + t.once + '</b><br>one-check focal points reached</div><div><b class="num" style="font-size:22px">' + t.noanswer + '</b><br>not answering, to retry</div></div>' +
      (late.length ? '<h3>Not reached inside their window</h3><table class="t"><tr><th>Island or group</th><th>Focal point</th><th>Priority</th><th>State</th><th>Officer</th></tr>' + late.map(function (r) {
        return '<tr><td>' + esc(areaFull(r.a)) + '</td><td>' + esc(r.f.name) + '</td><td>' + (r.a.kind === 'regional' ? 'Regional management' : PRI[r.a.priority]) + '</td><td>' + esc(S.statusLine(r.p, r.st, now)) + '</td><td>' + esc((D.user[r.callerId] || {}).name || '') + '</td></tr>';
      }).join('') + '</table>' : '<div class="ok">Everyone on the clock has been reached inside their window.</div>') + '</div>';
    html += '<div class="card"><h2>Open Help needed items</h2>' + (open.length ? open.map(escCard).join('') : '<div class="muted">None open.</div>') + '</div>';
    html += '<div class="card"><h2>Islands by reported situation</h2><table class="t"><tr><th>Situation</th><th class="n">Islands</th><th>Which</th></tr>' +
      [['urgent', 'Urgent'], ['help', 'Help needed'], ['watching', 'Watching'], ['fine', 'All fine'], ['none', 'No report yet']].map(function (s) {
        return '<tr><td>' + s[1] + '</td><td class="n">' + bySit[s[0]].length + '</td><td>' + esc(bySit[s[0]].map(function (a) { return a.name + (a.priority !== 'normal' ? ' (' + PRI[a.priority] + ')' : ''); }).join(', ')) + '</td></tr>';
      }).join('') + '</table><div class="muted small">This is the latest report from each island\'s focal point. "All fine" from a focal point does not mark individual staff as safe.</div></div>';
    st.regions.forEach(function (rg) {
      var areas = st.areas.filter(function (a) { return a.region === rg.name; });
      html += '<div class="card"><h2>' + esc(rg.name) + '</h2><div><b>Region note:</b> ' + (rg.note ? esc(rg.note) + ' <span class="muted small">(' + esc(rg.note_by || '') + ', ' + T(rg.note_at) + ')</span>' : '<span class="muted">none</span>') + '</div>' +
        '<table class="t"><tr><th>Island or group</th><th class="n">Staff</th><th>HR priority</th><th>Latest report</th><th>Latest note</th><th>Focal point reached</th><th>Officer</th></tr>' + areas.map(function (a) {
          var rows = D.rows.filter(function (r) { return r.a.key === a.key; });
          var lastR = rows.reduce(function (m, r) { return Math.max(m, r.p.lastReachedAt || 0); }, 0);
          var notes = [];
          if (a.situation && a.situation.note) notes.push(a.situation.note + ' (' + a.situation.from + ', ' + T(a.situation.at) + ')');
          if (a.note) notes.push('HR note: ' + a.note);
          return '<tr><td>' + esc(areaFull(a)) + '</td><td class="n">' + a.staff.total + '</td><td>' + (a.kind === 'regional' ? 'On the clock' : PRI[a.priority]) + (D.warnAtolls[a.atoll] ? ' · ' + LEVEL[D.warnAtolls[a.atoll]].toLowerCase() + ' warning area' : '') + '</td><td>' +
            (a.situation ? SIT[a.situation.situation] + ' ' + T(a.situation.at) : '<span class="muted">none yet</span>') + '</td><td>' + esc(notes.join(' · ')) + '</td><td>' + (lastR ? T(lastR) : '<span class="muted">not yet</span>') + '</td><td>' + esc((D.user[a.officer_id] || {}).name || '') + '</td></tr>';
        }).join('') + '</table></div>';
    });
    html += '<div class="card"><h2>Staff call list (separate, done in each officer\'s own time)</h2><div>' + sp.reached + ' of ' + sp.total + ' reached · ' + sp.noanswer + ' no answer · welfare: ' + sp.safe + ' safe, ' + sp.affected + ' affected but safe, ' + sp.help + ' need help, ' + sp.urgent + ' urgent, ' + sp.unknown + ' not known.</div>' +
      '<div class="muted small">This list has no deadline. A low figure here is not a problem.</div></div>';
    html += '<div class="card"><h2>Who covers what</h2><table class="t"><tr><th>Officer</th><th class="n">Staff</th><th>Islands and groups</th><th class="n">Staff list reached</th></tr>' + st.users.filter(function (u) { return u.on_calls; }).map(function (u) {
      var mine = st.areas.filter(function (a) { return a.officer_id === u.id; });
      var n = mine.reduce(function (s, a) { return s + a.staff.total; }, 0), r = mine.reduce(function (s, a) { return s + a.staff.reached; }, 0);
      return '<tr><td>' + esc(u.name) + '</td><td class="n">' + n + '</td><td>' + esc(mine.map(function (a) { return areaLabel(a) + ' ' + a.staff.total; }).join(', ')) + '</td><td class="n">' + r + '</td></tr>';
    }).join('') + '</table></div>';
    el.innerHTML = html;
  }

  // ---------- admin ----------
  function renderAdmin() {
    var el = $('v-admin');
    if (!ui.adminUsers) { loadUsers(); }
    var html = '<div class="card"><h2>Import the workbooks</h2><p class="muted">Nothing is saved until you check the preview and confirm. Importing again later keeps every handover, note and call.</p><div class="grid2">' +
      '<label class="field"><span>Regional HR call list (.xlsx)</span><input type="file" id="fCall" accept=".xlsx"></label>' +
      '<label class="field"><span>Employee master (.xlsx)</span><input type="file" id="fMaster" accept=".xlsx"></label>' +
      '<label class="field"><span>Starting allocation (.csv, optional: island or group, officer)</span><input type="file" id="fAlloc" accept=".csv,.txt"></label></div>' +
      '<div><button class="btn primary" data-act="import-preview">Preview</button></div><div id="planBox">' + planHtml() + '</div></div>';
    html += '<div class="card"><h2>Logins</h2><p class="muted">One login per person. Officers created by the import have no password until you set one here.</p><div id="usersBox">' + usersHtml() + '</div></div>';
    html += '<div class="card"><h2>Weather alerts</h2><p class="muted">Enter only what the Met Service has issued. Alerts stop showing as in force when their end time passes and stay in this history.</p>' + alertFormHtml() +
      '<h3>History</h3>' + (st.alerts.length ? st.alerts.map(function (a) { return alertCard(a, true); }).join('') : '<div class="muted">None yet.</div>') + '</div>';
    html += '<div class="card"><h2>Cyclone track</h2>' + trackFormHtml() + '</div>';
    html += '<div class="card"><h2>Backup</h2><p class="muted">Downloads a full copy of the database, including names and phone numbers. Keep it somewhere safe.</p><div><a class="btn" href="/api/admin/backup" download style="display:inline-flex;align-items:center;text-decoration:none">Download backup</a></div></div>';
    // keep chosen files across re-renders
    var files = ['fCall', 'fMaster', 'fAlloc'].map(function (id) { var e = $(id); return e && e.files && e.files.length ? e : null; });
    el.innerHTML = html;
    ['fCall', 'fMaster', 'fAlloc'].forEach(function (id, i) { if (files[i]) $(id).replaceWith(files[i]); });
  }
  function loadUsers() {
    if (ui.loadingUsers) return; ui.loadingUsers = true;
    request('GET', '/api/admin/users').then(function (d) { ui.loadingUsers = false; ui.adminUsers = d.users; if (ui.view === 'admin') { var b = $('usersBox'); if (b) b.innerHTML = usersHtml(); } }).catch(function () { ui.loadingUsers = false; });
  }
  function usersHtml() {
    if (!ui.adminUsers) return '<div class="muted">Loading.</div>';
    var e = ui.editUser;
    var form = e ? '<div class="pick"><b>' + (e.id ? 'Edit login' : 'New login') + '</b><div class="grid2">' +
      '<label class="field"><span>Name shown in the app</span><input class="txt" id="uName" value="' + esc(e.name || '') + '"></label>' +
      '<label class="field"><span>Username</span><input class="txt" id="uUser" autocapitalize="none" value="' + esc(e.username || '') + '"></label>' +
      '<label class="field"><span>Role</span><select class="sel" id="uRole">' + [['caller', 'Caller (HR officer)'], ['admin', 'Admin'], ['viewer', 'Viewer (no phone numbers)']].map(function (r) { return '<option value="' + r[0] + '"' + (e.role === r[0] ? ' selected' : '') + '>' + r[1] + '</option>'; }).join('') + '</select></label>' +
      '<label class="field"><span>' + (e.id ? 'New password (leave blank to keep)' : 'Password (8 or more characters)') + '</span><input class="txt" id="uPass" type="text" autocomplete="off"></label></div>' +
      '<label><input type="checkbox" id="uCalls"' + (e.on_calls ? ' checked' : '') + '> On the call team (appears in the caller dropdowns)</label>' +
      '<label><input type="checkbox" id="uActive"' + (e.active === 0 ? '' : ' checked') + '> Login active</label>' +
      '<div><button class="btn primary" data-act="user-save">Save login</button> <button class="btn" data-act="user-cancel">Cancel</button></div></div>' : '<div><button class="btn" data-act="user-new">Add a login</button></div>';
    return '<table class="t"><tr><th>Name</th><th>Username</th><th>Role</th><th>Call team</th><th>Password</th><th></th></tr>' + ui.adminUsers.map(function (u) {
      return '<tr><td>' + esc(u.name) + (u.active ? '' : ' <span class="chip tag">inactive</span>') + '</td><td>' + esc(u.username) + '</td><td>' + esc(u.role) + '</td><td>' + (u.on_calls ? 'Yes' : '') + '</td><td>' + (u.has_password ? 'Set' : '<span class="diff">Not set, cannot sign in</span>') + '</td><td><button class="btn sm" data-act="user-edit" data-id="' + u.id + '">Edit</button></td></tr>';
    }).join('') + '</table>' + form;
  }
  function planHtml() {
    var p = ui.plan; if (!p) return '';
    if (p.error) return '<div class="banner warn">' + esc(p.error) + '</div>';
    var bad = p.checks.filter(function (c) { return !c.ok; }).length;
    return '<h3>Preview</h3><table class="t"><tr><th>Check</th><th class="n">Expected</th><th class="n">In the workbooks</th><th></th></tr>' + p.checks.map(function (c) {
      return '<tr><td>' + esc(c.label) + '</td><td class="n">' + c.expected + '</td><td class="n">' + c.found + '</td><td class="' + (c.ok ? 'ok' : 'diff') + '">' + (c.ok ? 'Matches' : 'Different') + '</td></tr>';
    }).join('') + '</table>' +
      (bad ? '<div class="banner warn">' + bad + ' figure(s) differ from what was expected. Nothing has been dropped or forced. Check before confirming.</div>' : '') +
      '<h3>To look at</h3>' + (p.issues.length || p.flagged.length ? '<ul class="plain">' + p.flagged.map(function (f) { return '<li>Check location: ' + esc(f.name) + ' is listed under ' + esc(f.island) + '. ' + esc(f.note) + '. The call list is followed for now.</li>'; }).join('') + p.issues.map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') + '</ul>' : '<div class="ok">Nothing unusual.</div>') +
      '<h3>Who calls whom' + (p.allocation.source === 'file' ? ' (from the allocation file)' : ' (no allocation file: taken from the workbook\'s HR Focal Point column)') + '</h3><table class="t"><tr><th>Officer</th><th class="n">Staff</th><th>Islands and groups</th></tr>' + p.allocation.perOfficer.map(function (o) {
        return '<tr><td>' + esc(o.officer) + '</td><td class="n">' + o.staff + '</td><td>' + esc(o.areas.join(', ')) + '</td></tr>';
      }).join('') + '</table>' +
      (p.reimport.firstImport ? '' : '<div class="banner info">Re-import: ' + p.reimport.added + ' added, ' + p.reimport.removed.length + ' no longer listed' + (p.reimport.removed.length ? ' (' + esc(p.reimport.removed.join(', ')) + ')' : '') + ', ' + p.reimport.moved + ' moved island. Existing officers, handovers, notes, focal points and call history are kept.</div>') +
      '<div class="muted">Focal points to be created: ' + p.newFocals + ' (' + p.focalTally.regional + ' regional management, ' + (p.focalTally.lead + p.focalTally.leadTwo) + ' islands by Lead Financial Advisor, ' + p.focalTally.senior + ' islands by seniority, ' + p.focalTally.cca + ' Contact Centre). Branch suggestions carry a "to confirm" tag.</div>' +
      '<div><button class="btn primary big" data-act="import-apply">Confirm import of ' + p.counts.total + ' people</button> <button class="btn" data-act="import-cancel">Cancel</button></div>';
  }
  function alertFormHtml() {
    var a = ui.editAlert || {}, now = nowMs();
    var sel = a.atolls || [];
    return '<div class="pick"><b>' + (a.id ? 'Edit or extend alert' : 'Add an alert') + '</b><div class="grid2">' +
      '<label class="field"><span>Level</span><select class="sel" id="aLevel">' + Object.keys(LEVEL).map(function (l) { return '<option value="' + l + '"' + (a.level === l ? ' selected' : '') + '>' + LEVEL[l] + '</option>'; }).join('') + '</select></label>' +
      '<label class="field"><span>Area as worded in the alert</span><input class="txt" id="aArea" value="' + esc(a.area || '') + '"></label>' +
      '<label class="field"><span>In force from (Maldives time)</span><input class="txt" type="datetime-local" id="aStart" value="' + S.toLocalInput(a.starts_at || now) + '"></label>' +
      '<label class="field"><span>Until (Maldives time)</span><input class="txt" type="datetime-local" id="aEnd" value="' + S.toLocalInput(a.ends_at || now + 6 * S.HOUR) + '"></label>' +
      '<label class="field"><span>Issued at (optional)</span><input class="txt" type="datetime-local" id="aIssued" value="' + S.toLocalInput(a.issued_at) + '"></label>' +
      '<label class="field"><span>Source</span><input class="txt" id="aSource" value="' + esc(a.source || 'Maldives Meteorological Service') + '"></label></div>' +
      '<div class="field"><span>Atolls covered (shaded on the map)</span><div class="atolls">' + Object.keys(cfg.atolls).map(function (c) { return '<label><input type="checkbox" class="aAtoll" value="' + c + '"' + (sel.indexOf(c) >= 0 ? ' checked' : '') + '> ' + esc(c) + ' ' + esc(cfg.atolls[c].name) + '</label>'; }).join('') + '</div></div>' +
      '<label class="field"><span>Details</span><textarea class="txt" id="aDetails" rows="2">' + esc(a.details || '') + '</textarea></label>' +
      '<div><button class="btn primary" data-act="alert-save">' + (a.id ? 'Save changes' : 'Add alert') + '</button>' + (a.id ? ' <button class="btn" data-act="alert-cancel">Cancel</button>' : '') + '</div></div>';
  }
  function trackFormHtml() {
    var t = st.track || {}, c = ui.trackCheck;
    return '<p class="muted">The app never makes up storm data. Type or paste the forecast points from the official bulletin (IMD or the Met Service). One point per line:<br><code>time, latitude, longitude, classification, max wind, r34, r50, r64</code><br>The three wind radii are optional. Example line: <code>2026-12-11 03:00, 2.4N, 74.1E, Cyclonic Storm, 45</code></p>' +
      (st.track ? '<div class="banner info">Current track: ' + st.track.points.length + ' points from ' + esc(st.track.source) + ', entered by ' + esc(st.track.entered_by) + ' at ' + S.fmtFull(st.track.entered_at) + '.</div>' : '<div class="banner info">No forecast track entered.</div>') +
      '<div class="grid2"><label class="field"><span>Source (bulletin name and number)</span><input class="txt" id="tSource" data-k="t-src" data-draft value="' + esc(draft('t-src', t.source)) + '"></label>' +
      '<label class="field"><span>Bulletin issued at</span><input class="txt" id="tIssued" data-k="t-iss" data-draft placeholder="e.g. 10 Dec 2026 1730 IST" value="' + esc(draft('t-iss', t.issued)) + '"></label>' +
      '<label class="field"><span>Times in the bulletin are in</span><select class="sel" id="tTz">' + [['utc', 'UTC'], ['ist', 'India time (UTC+5:30)'], ['mvt', 'Maldives time (UTC+5)']].map(function (o) { return '<option value="' + o[0] + '"' + ((t.tz || 'utc') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
      '<label class="field"><span>Wind speed unit</span><select class="sel" id="tWind">' + [['kt', 'Knots'], ['kmh', 'km/h'], ['mph', 'mph']].map(function (o) { return '<option value="' + o[0] + '"' + ((t.wind_unit || 'kt') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
      '<label class="field"><span>Wind radii unit</span><select class="sel" id="tRad">' + [['nm', 'Nautical miles'], ['km', 'Kilometres']].map(function (o) { return '<option value="' + o[0] + '"' + ((t.radius_unit || 'nm') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label></div>' +
      '<label class="field"><span>Forecast points</span><textarea class="txt" id="tText" rows="7" data-k="t-text" data-draft spellcheck="false">' + esc(draft('t-text', t.raw)) + '</textarea></label>' +
      '<label><input type="checkbox" id="tEst"' + (t.estimate ? ' checked' : '') + '> Where the bulletin gives no wind radii, draw rough rings estimated from wind speed. They are labelled "Estimated, not an official warning".</label>' +
      (c ? (c.errors.length ? '<div class="banner warn"><ul class="plain">' + c.errors.map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + '</ul></div>' :
        '<table class="t"><tr><th>Maldives time</th><th>Lat</th><th>Lon</th><th>Classification</th><th class="n">Wind</th><th>Radii (km)</th></tr>' + c.points.map(function (p) { return '<tr><td>' + S.fmtFull(p.t) + '</td><td>' + p.lat + '</td><td>' + p.lon + '</td><td>' + esc(p.cls) + '</td><td class="n">' + p.wind + '</td><td>' + (p.radii ? esc(Object.keys(p.radii).map(function (k) { return k + ' kt: ' + p.radii[k]; }).join(', ')) : 'not given') + '</td></tr>'; }).join('') + '</table>') : '') +
      '<div><button class="btn" data-act="track-check">Check</button> <button class="btn primary" data-act="track-save">Save track</button> ' + (st.track ? '<button class="btn danger" data-act="track-clear">Remove track</button>' : '') + '</div>';
  }
  function trackBody() {
    return { source: $('tSource').value, issued: $('tIssued').value, tz: $('tTz').value, wind_unit: $('tWind').value, radius_unit: $('tRad').value, estimate: $('tEst').checked, text: $('tText').value };
  }
  function fileB64(input) {
    return new Promise(function (resolve, reject) {
      var f = input.files && input.files[0]; if (!f) return resolve(null);
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).split(',')[1] || ''); };
      r.onerror = function () { reject(new Error('Could not read ' + f.name)); };
      r.readAsDataURL(f);
    });
  }
  function fileText(input) {
    return new Promise(function (resolve) {
      var f = input.files && input.files[0]; if (!f) return resolve('');
      var r = new FileReader(); r.onload = function () { resolve(String(r.result)); }; r.onerror = function () { resolve(''); }; r.readAsText(f);
    });
  }

  // ---------- actions ----------
  function focalById(id) { for (var i = 0; i < st.focals.length; i++) if (st.focals[i].id === id) return st.focals[i]; return null; }
  function recordCall(fid, outcome, situation) {
    var f = focalById(fid); if (!f) return;
    var nk = 'fn-' + fid, note = ui.drafts[nk] || '';
    var a = D.area[f.area_key];
    var desc = f.name + ', ' + areaLabel(a) + ': ' + (outcome === 'reached' ? 'Reached' + (situation ? ', ' + SIT[situation] : '') : 'No answer');
    ui.sit = null; delete ui.drafts[nk];
    save(desc, '/api/call', { client_id: uid(), uid: f.uid, area_key: f.area_key, outcome: outcome, situation: situation || null, note: note });
    renderAll();
  }
  function staffUpdate(u, body, desc) {
    body.uid = u; body.client_id = uid();
    save(desc, '/api/staff-update', body);
  }
  function staffByUid(u) { return (st.staff || []).filter(function (s) { return s.uid === u; })[0]; }

  document.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-act]'); if (!b || b.tagName === 'SELECT' || b.tagName === 'INPUT' || b.tagName === 'TEXTAREA') return;
    var act = b.getAttribute('data-act'), fid = Number(b.getAttribute('data-fid')), key = b.getAttribute('data-key');
    switch (act) {
      case 'view': ui.view = b.getAttribute('data-v'); location.hash = ui.view; ui.meMenu = false; renderAll(); window.scrollTo(0, 0); break;
      case 'me-menu': ui.meMenu = !ui.meMenu; renderChrome(); break;
      case 'logout': request('POST', '/api/logout', {}).then(showLogin, showLogin); break;
      case 'pw-save': save('Password change', '/api/password', { current: $('pwCur').value, next: $('pwNew').value }, function () { ui.meMenu = false; renderChrome(); }); break;
      case 'retry': var f = ui.failed.splice(Number(b.getAttribute('data-i')), 1)[0]; renderFailed(); if (f) save(f.desc, f.path, f.body, f.done); break;
      case 'discard': ui.failed.splice(Number(b.getAttribute('data-i')), 1); renderFailed(); break;
      case 'filter': ui.filter = b.getAttribute('data-f'); if (String(ui.filter) === String(me.id) && me.on_calls) ui.filter = 'mine'; renderAll(); break;
      case 'reached': ui.sit = ui.sit === fid ? null : fid; renderAll(); break;
      case 'noanswer': recordCall(fid, 'noanswer'); break;
      case 'sit': recordCall(fid, 'reached', b.getAttribute('data-s')); break;
      case 'more': ui.more = ui.more === fid ? null : fid; renderAll(); break;
      case 'void': if (window.confirm('Mark this entry as a mistake? It stays in the history, struck through.')) save('Mark entry as a mistake', '/api/call/void', { id: Number(b.getAttribute('data-id')) }); break;
      case 'esc': save('Help item', '/api/escalation', { id: Number(b.getAttribute('data-id')), status: b.getAttribute('data-status') }); break;
      case 'area-open': ui.openArea = ui.openArea === key ? null : key; ui.pick = null; renderAll(); break;
      case 'area-priority': save('Priority for ' + areaLabel(D.area[key]), '/api/area', { key: key, priority: b.getAttribute('data-p') }); break;
      case 'f-confirm': save('Confirm focal point', '/api/focal', { action: 'confirm', id: fid }); break;
      case 'f-backup': save('Focal point', '/api/focal', { action: 'backup', id: fid, backup: b.getAttribute('data-b') === '1' }); break;
      case 'f-remove': if (window.confirm('Remove this focal point from the island? Their call history is kept.')) save('Remove focal point', '/api/focal', { action: 'remove', id: fid }); break;
      case 'f-swap': ui.pick = { area: key, replace: fid }; delete ui.drafts.pick; renderAll(); break;
      case 'f-add': ui.pick = { area: key, replace: null }; delete ui.drafts.pick; renderAll(); break;
      case 'pick-cancel': ui.pick = null; renderAll(); break;
      case 'pick':
        var body = ui.pick.replace ? { action: 'swap', id: ui.pick.replace, uid: b.getAttribute('data-uid') } : { action: 'add', area_key: ui.pick.area, uid: b.getAttribute('data-uid') };
        ui.pick = null; save('Focal point', '/api/focal', body); renderAll(); break;
      case 'map-tab': ui.mapTab = b.getAttribute('data-t'); renderAll(); break;
      case 'play':
        if (ui.playing) { clearInterval(ui.playing); ui.playing = null; b.textContent = 'Play'; break; }
        b.textContent = 'Pause';
        var pts = st.track.points; if (ui.sliderT >= pts[pts.length - 1].t) ui.sliderT = pts[0].t;
        ui.playing = setInterval(function () {
          var end = st.track ? st.track.points[st.track.points.length - 1].t : 0;
          ui.sliderT = Math.min(end, ui.sliderT + 30 * 60000); if (st.track) drawStorm();
          if (ui.sliderT >= end) { clearInterval(ui.playing); ui.playing = null; var pb = document.querySelector('[data-act="play"]'); if (pb) pb.textContent = 'Play'; }
        }, 200);
        break;
      case 'track-now': var p2 = st.track.points; ui.sliderT = Math.min(p2[p2.length - 1].t, Math.max(p2[0].t, nowMs())); drawStorm(); break;
      case 'staff-who': ui.staffWho = b.getAttribute('data-f'); renderAll(); break;
      case 's-contact': var s1 = staffByUid(b.getAttribute('data-uid')); staffUpdate(s1.uid, { contact: b.getAttribute('data-v') }, s1.name + ': ' + (b.getAttribute('data-v') === 'reached' ? 'Reached' : 'No answer')); break;
      case 's-welfare': var s2 = staffByUid(b.getAttribute('data-uid')); staffUpdate(s2.uid, { welfare: b.getAttribute('data-v') }, s2.name + ': ' + WEL[b.getAttribute('data-v')]); break;
      case 'print': window.print(); break;
      // admin
      case 'import-preview':
        Promise.all([fileB64($('fCall')), fileB64($('fMaster')), fileText($('fAlloc'))]).then(function (r) {
          if (!r[0] || !r[1]) { toast('Choose both workbooks first.', true); return; }
          return request('POST', '/api/admin/import/preview', { callList: r[0], master: r[1], allocation: r[2] }).then(function (p) { ui.plan = p; renderAll(); });
        }).catch(function (e) { ui.plan = { error: e.status ? e.message : 'Could not reach the server.' }; renderAll(); });
        break;
      case 'import-apply': save('Import', '/api/admin/import/apply', { token: ui.plan.token }, function () { ui.plan = null; ui.adminUsers = null; }); break;
      case 'import-cancel': ui.plan = null; renderAll(); break;
      case 'user-new': ui.editUser = { role: 'caller', on_calls: 1, active: 1 }; renderAll(); break;
      case 'user-edit': ui.editUser = ui.adminUsers.filter(function (u) { return u.id === Number(b.getAttribute('data-id')); })[0]; renderAll(); break;
      case 'user-cancel': ui.editUser = null; renderAll(); break;
      case 'user-save':
        save('Login', '/api/admin/user', { id: ui.editUser.id, name: $('uName').value, username: $('uUser').value, role: $('uRole').value, password: $('uPass').value, on_calls: $('uCalls').checked, active: $('uActive').checked }, function () { ui.editUser = null; ui.adminUsers = null; });
        break;
      case 'alert-edit': ui.editAlert = st.alerts.filter(function (a) { return a.id === Number(b.getAttribute('data-id')); })[0]; renderAll(); break;
      case 'alert-cancel': ui.editAlert = null; renderAll(); break;
      case 'alert-end': if (window.confirm('End this alert now? It stays in the history.')) save('End alert', '/api/admin/alert', { id: Number(b.getAttribute('data-id')), end: true }); break;
      case 'alert-save':
        save('Weather alert', '/api/admin/alert', {
          id: ui.editAlert ? ui.editAlert.id : undefined, level: $('aLevel').value, area: $('aArea').value, source: $('aSource').value, details: $('aDetails').value,
          starts_at: S.fromLocalInput($('aStart').value), ends_at: S.fromLocalInput($('aEnd').value), issued_at: S.fromLocalInput($('aIssued').value),
          atolls: Array.prototype.filter.call(document.querySelectorAll('.aAtoll'), function (c) { return c.checked; }).map(function (c) { return c.value; }),
        }, function () { ui.editAlert = null; });
        break;
      case 'track-check': request('POST', '/api/admin/track', Object.assign(trackBody(), { dry: true })).then(function (r) { ui.trackCheck = r; renderAll(); }).catch(function (e) { toast(e.message, true); }); break;
      case 'track-save':
        request('POST', '/api/admin/track', trackBody()).then(function (r) {
          if (r.errors && r.errors.length) { ui.trackCheck = r; renderAll(); toast('Not saved. Fix the lines listed.', true); return; }
          ui.trackCheck = null; ['t-src', 't-iss', 't-text'].forEach(function (k) { delete ui.drafts[k]; }); toast('Saved'); ui.refresh = true; poll(true);
        }).catch(function (e) { toast(e.status ? e.message : 'Not saved. No connection.', true); });
        break;
      case 'track-clear': if (window.confirm('Remove the track from the map?')) save('Remove track', '/api/admin/track', { clear: true }, function () { ['t-src', 't-iss', 't-text'].forEach(function (k) { delete ui.drafts[k]; }); }); break;
    }
  });
  document.addEventListener('change', function (ev) {
    var el = ev.target, act = el.getAttribute && el.getAttribute('data-act'); if (!act) return;
    var key = el.getAttribute('data-key'), body0;
    var clear = function (k) { return function () { delete ui.drafts[k]; }; };
    if (act === 'fcaller') { if (el.value) save('Hand over this call', '/api/focal', { action: 'caller', id: Number(el.getAttribute('data-fid')), caller_id: Number(el.value) }); }
    else if (act === 'area-officer') { if (el.value) save('Hand over ' + areaLabel(D.area[key]), '/api/area', { key: key, officer_id: Number(el.value) }); }
    else if (act === 'area-interval') save('Clock for ' + areaLabel(D.area[key]), '/api/area', { key: key, interval_h: Number(el.value) });
    else if (act === 'area-note') save('Note for ' + areaLabel(D.area[key]), '/api/area', { key: key, note: el.value }, clear(el.getAttribute('data-k')));
    else if (act === 'region-note') save('Region note', '/api/region', { key: key, note: el.value }, clear(el.getAttribute('data-k')));
    else if (act === 's-note') { var s = staffByUid(el.getAttribute('data-uid')); if (s && el.value.trim() && el.value !== s.note) { var dk = el.getAttribute('data-k'); body0 = { note: el.value, uid: s.uid, client_id: uid() }; save(s.name + ': note', '/api/staff-update', body0, clear(dk)); } }
    else if (act === 'staff-show') { ui.staffShow = el.value; renderAll(); }
    if (el.tagName === 'SELECT') el.blur();
  });
  document.addEventListener('input', function (ev) {
    var el = ev.target; if (!el.hasAttribute || !el.hasAttribute('data-draft')) return;
    ui.drafts[el.getAttribute('data-k')] = el.value;
    var act = el.getAttribute('data-act');
    if (act === 'pick-q' || act === 'staff-q') renderAll();
  });

  // ---------- start ----------
  (function () {
    var root = document.documentElement, btn = $('modeBtn'), saved = null;
    try { saved = localStorage.getItem('kaani-mode'); } catch (e) { /* cosmetic only */ }
    function set(m) { root.setAttribute('data-mode', m); btn.textContent = m === 'dark' ? 'Light' : 'Dark'; }
    set(saved === 'light' ? 'light' : 'dark');
    btn.addEventListener('click', function () { var m = root.getAttribute('data-mode') === 'dark' ? 'light' : 'dark'; set(m); try { localStorage.setItem('kaani-mode', m); } catch (e) { /* ignore */ } });
  })();
  window.addEventListener('hashchange', function () { var v = location.hash.replace('#', ''); if (st && v && v !== ui.view) { ui.view = v; renderAll(); } });
  setInterval(function () { if (st && !signedOut) { derive(); renderAll(true); } }, 20000);
  poll(true);
})();
