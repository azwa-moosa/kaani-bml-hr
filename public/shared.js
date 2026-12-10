// Logic shared by the browser and the server (and the tests): clock states, Maldives time, storm-track maths.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KShared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var HOUR = 3600000;
  var MVT = 5 * HOUR;          // Maldives time is UTC+5 all year
  var GRACE = 15 * 60000;      // "Due now" for 15 minutes, then "Overdue"
  var PRIORITY_RANK = { high: 2, watch: 1, normal: 0 };
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function mv(ms) { return new Date(ms + MVT); }
  function hm(ms) { var d = mv(ms); return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()); }
  function dayKey(ms) { var d = mv(ms); return d.getUTCFullYear() * 10000 + d.getUTCMonth() * 100 + d.getUTCDate(); }
  function dm(ms) { var d = mv(ms); return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()]; }
  // "21:40" today, "11 Dec 02:00" on any other day. Always Maldives time.
  function fmt(ms, now) {
    if (!ms) return '';
    return dayKey(ms) === dayKey(now == null ? Date.now() : now) ? hm(ms) : dm(ms) + ' ' + hm(ms);
  }
  function fmtFull(ms) { if (!ms) return ''; var d = mv(ms); return dm(ms) + ' ' + d.getUTCFullYear() + ' ' + hm(ms); }
  function fmtDay(ms) { if (!ms) return ''; return DAYS[mv(ms).getUTCDay()] + ' ' + hm(ms); }
  // <input type="datetime-local"> value <-> epoch ms, read as Maldives time.
  function toLocalInput(ms) {
    if (!ms) return '';
    var d = mv(ms);
    return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()) + 'T' + p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes());
  }
  function fromLocalInput(s, offsetMs) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(s || '');
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - (offsetMs == null ? MVT : offsetMs);
  }

  // ----- Focal point clock -----
  // person: { onClock, intervalMs, priority, lastReachedAt, last: {outcome, at} | null }
  // States: notcalled, reached, due, overdue, noanswer, done
  function focalStatus(person, now) {
    var last = person.last || null;
    var reached = person.lastReachedAt || 0;
    var noAnswer = !!(last && last.outcome === 'noanswer' && last.at >= reached);
    var due = person.onClock && reached ? reached + person.intervalMs : null;
    var state;
    if (!reached) state = noAnswer ? 'noanswer' : 'notcalled';
    else if (!person.onClock) state = 'done';
    else if (noAnswer) state = 'noanswer';
    else if (now < due) state = 'reached';
    else if (now < due + GRACE) state = 'due';
    else state = 'overdue';
    // "Lapsed" means this person has no check inside their window right now.
    var lapsed = person.onClock ? (!reached || now >= due) : !reached;
    var inWindow = person.onClock ? !!(reached && now < due) : !!reached;
    return { state: state, due: due, lapsed: lapsed, inWindow: inWindow, noAnswer: noAnswer };
  }

  // Lower number = higher in the Call now list.
  // 0 open help on the area, 1 overdue High, 2 overdue Watch, 3 overdue regional management,
  // 4 no-answer retries, 5 due now, 6 not called yet (normal), 7 reached and on the clock, 8 done.
  function focalRank(person, status, hasOpenHelp) {
    if (hasOpenHelp) return 0;
    var late = person.onClock && status.lapsed && status.state !== 'due';
    if (late && person.priority === 'high') return 1;
    if (late && person.priority === 'watch') return 2;
    if (late) return 3;
    if (status.state === 'noanswer') return 4;
    if (status.state === 'due') return 5;
    if (status.state === 'notcalled') return 6;
    if (status.state === 'reached') return 7;
    return 8;
  }

  var STATE_LABEL = { notcalled: 'Not called yet', reached: 'Reached', due: 'Due now', overdue: 'Overdue', noanswer: 'No answer (retry)', done: 'Reached, done' };
  function statusLine(person, st, now) {
    var bits = [];
    if (st.state === 'reached') bits.push('Reached ' + fmt(person.lastReachedAt, now) + ' (next due ' + fmt(st.due, now) + ')');
    else if (st.state === 'done') bits.push('Reached ' + fmt(person.lastReachedAt, now) + ', one check done');
    else if (st.state === 'due') bits.push('Due now (since ' + fmt(st.due, now) + ')');
    else if (st.state === 'overdue') bits.push('Overdue (was due ' + fmt(st.due, now) + ')');
    else if (st.state === 'noanswer') {
      bits.push('No answer ' + fmt(person.last.at, now) + ' (retry)');
      bits.push(person.lastReachedAt ? 'last reached ' + fmt(person.lastReachedAt, now) : 'not reached yet');
    } else bits.push('Not called yet');
    return bits.join(' · ');
  }


  // ----- The whole focal-point picture from the shared state: who is on the clock, in what state, in what order -----
  function picture(st, now) {
    var d = { now: now, area: {}, user: {}, help: {}, persons: {}, rows: [], officers: {} };
    st.areas.forEach(function (a) { d.area[a.key] = a; });
    st.users.forEach(function (u) { d.user[u.id] = u; });
    st.escalations.forEach(function (e) { if (e.status !== 'resolved') (d.help[e.area_key] = d.help[e.area_key] || []).push(e); });
    st.focals.forEach(function (f) {
      var a = d.area[f.area_key]; if (!a || f.backup) return;
      var onClock = a.interval_h > 0 && (a.kind === 'regional' || a.priority !== 'normal');
      var p = d.persons[f.uid] || (d.persons[f.uid] = { uid: f.uid, name: f.name, onClock: false, intervalMs: Infinity, priority: 'normal', lastReachedAt: f.lastReachedAt, last: f.last, callerId: null });
      if (onClock) { p.onClock = true; p.intervalMs = Math.min(p.intervalMs, a.interval_h * HOUR); }
      var pr = a.kind === 'regional' ? 'normal' : a.priority;
      if (PRIORITY_RANK[pr] > PRIORITY_RANK[p.priority]) p.priority = pr;
      if (p.callerId == null) p.callerId = f.caller_id || a.officer_id || 0;
    });
    Object.keys(d.persons).forEach(function (k) { d.persons[k].st = focalStatus(d.persons[k], now); });
    st.focals.forEach(function (f) {
      var a = d.area[f.area_key]; if (!a || f.backup) return;
      var p = d.persons[f.uid];
      d.rows.push({ f: f, a: a, p: p, st: p.st, callerId: f.caller_id || a.officer_id || 0, help: !!d.help[a.key], rank: focalRank(p, p.st, !!d.help[a.key]) });
    });
    d.rows.sort(function (x, y) {
      return x.rank - y.rank || PRIORITY_RANK[y.p.priority] - PRIORITY_RANK[x.p.priority] ||
        (x.st.due || 0) - (y.st.due || 0) || x.a.name.localeCompare(y.a.name) || x.f.name.localeCompare(y.f.name);
    });
    st.users.forEach(function (u) { if (u.on_calls) d.officers[u.id] = { total: 0, ok: 0, open: 0 }; });
    var tot = { clock: 0, inWindow: 0, late: 0, noanswer: 0, once: 0, onceDone: 0, people: 0 };
    Object.keys(d.persons).forEach(function (k) {
      var p = d.persons[k], o = d.officers[p.callerId];
      tot.people++;
      if (p.onClock) { tot.clock++; if (p.st.inWindow) tot.inWindow++; else if (p.st.state !== 'noanswer') tot.late++; }
      else { tot.once++; if (p.st.inWindow) tot.onceDone++; }
      if (p.st.state === 'noanswer') tot.noanswer++;
      if (o) { o.total++; if (p.st.inWindow) o.ok++; else o.open++; }
    });
    d.tot = tot;
    return d;
  }

  // ----- Weather alerts -----
  function alertActive(a, now) { return a.starts_at <= now && now < a.ends_at; }
  function alertPhase(a, now) { return now < a.starts_at ? 'upcoming' : now < a.ends_at ? 'active' : 'ended'; }

  // ----- Storm track -----
  var KM_PER_NM = 1.852;
  function toKt(v, unit) { return unit === 'kmh' ? v / 1.852 : unit === 'mph' ? v / 1.15078 : v; }
  function haversineKm(lat1, lon1, lat2, lon2) {
    var R = 6371, r = Math.PI / 180;
    var dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  // Position at time t, straight-line between the entered points. Null outside the entered period.
  function trackAt(points, t) {
    if (!points || !points.length) return null;
    if (t < points[0].t || t > points[points.length - 1].t) return null;
    for (var i = 0; i < points.length - 1; i++) {
      var a = points[i], b = points[i + 1];
      if (t >= a.t && t <= b.t) {
        var f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
        var out = { t: t, lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, wind: a.wind + (b.wind - a.wind) * f, cls: f < 0.5 ? a.cls : b.cls, radii: null, between: f > 0 && f < 1 };
        if (a.radii && b.radii) {
          out.radii = {};
          for (var k in a.radii) if (b.radii[k] != null) out.radii[k] = a.radii[k] + (b.radii[k] - a.radii[k]) * f;
        } else if (a.radii && f === 0) out.radii = a.radii;
        else if (b.radii && f === 1) out.radii = b.radii;
        else if (a.radii || b.radii) out.radii = f < 0.5 ? a.radii : b.radii;
        return out;
      }
    }
    var p = points[points.length - 1];
    return { t: t, lat: p.lat, lon: p.lon, wind: p.wind, cls: p.cls, radii: p.radii || null, between: false };
  }
  // Closest the entered track comes to a place: { t, km }.
  function closestApproach(points, lat, lon) {
    if (!points || !points.length) return null;
    var best = null, step = 10 * 60000;
    var end = points[points.length - 1].t;
    for (var t = points[0].t; ; t += step) {
      if (t > end) t = end;
      var p = trackAt(points, t);
      var km = haversineKm(lat, lon, p.lat, p.lon);
      if (!best || km < best.km) best = { t: t, km: km };
      if (t >= end) break;
    }
    return best;
  }
  // Rough ring sizes from the maximum wind alone, used only when the admin switches estimates on
  // and the bulletin gave no radii. Simple decay model with an assumed 40 km core. Not official.
  function estimatedRadiiKm(windKt) {
    var out = {}, core = 40;
    [34, 50, 64].forEach(function (thr) { if (windKt > thr) out[thr] = core * Math.pow(windKt / thr, 2); });
    return out;
  }

  return {
    HOUR: HOUR, MVT: MVT, GRACE: GRACE, PRIORITY_RANK: PRIORITY_RANK, STATE_LABEL: STATE_LABEL, KM_PER_NM: KM_PER_NM,
    hm: hm, fmt: fmt, fmtFull: fmtFull, fmtDay: fmtDay, toLocalInput: toLocalInput, fromLocalInput: fromLocalInput,
    focalStatus: focalStatus, focalRank: focalRank, statusLine: statusLine, picture: picture,
    alertActive: alertActive, alertPhase: alertPhase,
    toKt: toKt, haversineKm: haversineKm, trackAt: trackAt, closestApproach: closestApproach, estimatedRadiiKm: estimatedRadiiKm
  };
});
