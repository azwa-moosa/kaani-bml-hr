'use strict';
// Minimal .xlsx reader: first worksheet only, every cell returned as trimmed text.
// No dependencies, so the app installs on a server with no internet access.
const zlib = require('node:zlib');

const MAX_PART = 64 * 1024 * 1024;

function unzip(buf) {
  let i = buf.length - 22;
  while (i >= 0 && buf.readUInt32LE(i) !== 0x06054b50) i--;
  if (i < 0) throw new Error('This is not an .xlsx file (no zip directory found).');
  const count = buf.readUInt16LE(i + 10);
  let off = buf.readUInt32LE(i + 16);
  const files = new Map();
  for (let k = 0; k < count; k++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('The .xlsx file is damaged.');
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nlen = buf.readUInt16LE(off + 28);
    const elen = buf.readUInt16LE(off + 30);
    const clen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nlen);
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const data = buf.subarray(start, start + csize);
    if (method === 0) files.set(name, data);
    else if (method === 8) files.set(name, zlib.inflateRawSync(data, { maxOutputLength: MAX_PART }));
    off += 46 + nlen + elen + clen;
  }
  return files;
}

function unesc(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&')
    .replace(/_x([0-9a-fA-F]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}

function textOf(xml) {
  // Join every <t> run, ignoring phonetic guides.
  const clean = xml.replace(/<rPh[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(clean))) out += unesc(m[1]);
  return out;
}

function colIndex(ref) {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c <= 90) n = n * 26 + (c - 64);
    else break;
  }
  return n - 1;
}

function attr(s, name) {
  const m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(s);
  return m ? m[1] : null;
}

// Returns { sheetName, rows: string[][] } for the first sheet.
function readFirstSheet(buf) {
  const files = unzip(buf);
  const get = (n) => (files.has(n) ? files.get(n).toString('utf8') : null);
  const wb = get('xl/workbook.xml');
  if (!wb) throw new Error('This file is not an Excel workbook (.xlsx).');
  const firstSheet = /<sheet\s[^>]*>/.exec(wb);
  if (!firstSheet) throw new Error('The workbook has no sheets.');
  const sheetName = unesc(attr(firstSheet[0], 'name') || '');
  const rid = attr(firstSheet[0], 'r:id');
  let target = 'worksheets/sheet1.xml';
  const rels = get('xl/_rels/workbook.xml.rels');
  if (rels && rid) {
    const relRe = /<Relationship\s[^>]*>/g;
    let m;
    while ((m = relRe.exec(rels))) if (attr(m[0], 'Id') === rid) target = attr(m[0], 'Target') || target;
  }
  target = target.replace(/^\/?xl\//, '').replace(/^\//, '');
  const sheet = get('xl/' + target);
  if (!sheet) throw new Error('Could not find the first sheet inside the workbook.');

  const shared = [];
  const sst = get('xl/sharedStrings.xml');
  if (sst) {
    const re = /<si>([\s\S]*?)<\/si>|<si\/>/g;
    let m;
    while ((m = re.exec(sst))) shared.push(m[1] ? textOf(m[1]) : '');
  }

  const rows = [];
  let numericCells = 0;
  const rowRe = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rm;
  while ((rm = rowRe.exec(sheet))) {
    const row = [];
    if (rm[1]) {
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      let next = 0;
      while ((cm = cellRe.exec(rm[1]))) {
        const ref = attr(cm[1], 'r');
        const idx = ref ? colIndex(ref) : next;
        next = idx + 1;
        const t = attr(cm[1], 't');
        const body = cm[2] || '';
        let val = '';
        if (t === 'inlineStr') val = textOf(body);
        else {
          const v = /<v>([\s\S]*?)<\/v>/.exec(body);
          if (v) {
            if (t === 's') val = shared[parseInt(v[1], 10)] || '';
            else {
              val = unesc(v[1]);
              if (t !== 'str' && t !== 'b' && t !== 'e') numericCells++;
            }
          }
        }
        row[idx] = String(val).trim();
      }
    }
    for (let k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = '';
    rows.push(row);
  }
  return { sheetName, rows, numericCells };
}

// Turns the first sheet into objects keyed by trimmed header text.
function readTable(buf) {
  const { sheetName, rows, numericCells } = readFirstSheet(buf);
  let h = 0;
  while (h < rows.length && rows[h].every((c) => !c)) h++;
  if (h >= rows.length) throw new Error('The first sheet is empty.');
  const headers = rows[h].map((c) => c.trim());
  const out = [];
  for (let r = h + 1; r < rows.length; r++) {
    if (rows[r].every((c) => !c)) continue;
    const o = {};
    headers.forEach((name, i) => { if (name) o[name] = (rows[r][i] || '').trim(); });
    o._row = r + 1;
    out.push(o);
  }
  return { sheetName, headers: headers.filter(Boolean), rows: out, numericCells };
}

module.exports = { readTable, readFirstSheet };
