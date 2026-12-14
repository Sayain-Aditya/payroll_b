const XLSX = require('xlsx');

const STATUS_MAP = {
  p: 'present', present: 'present',
  a: 'absent',  absent: 'absent',
  l: 'leave',   leave: 'leave',
  h: 'halfday', hd: 'halfday', halfday: 'halfday', 'half day': 'halfday',
  ho: 'holiday', holiday: 'holiday',
  ew: 'extrawork', ewo: 'extrawork', extrawork: 'extrawork', 'extra work': 'extrawork',
};

// Month name → number
const MONTH_NAMES = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };

const norm  = (v) => String(v ?? '').trim().toLowerCase();
const empty = (v) => v === '' || v == null;

function stripSalutation(name) {
  return name.replace(/^(mr\.?|mrs\.?|ms\.?|dr\.?|prof\.?)\s*/i, '').trim();
}

/**
 * Try to extract a day number from a header cell.
 * Handles: 1, 2 … 31  OR  01-Nov, 02-Nov, 1-Nov, Nov-01 etc.
 * Returns null if not a day column.
 */
function parseDayHeader(cell, targetMonth) {
  const s = String(cell ?? '').trim();
  if (!s) return null;

  // Plain integer: 1–31
  const n = Number(s);
  if (Number.isInteger(n) && n >= 1 && n <= 31) return n;

  // Date-like: DD-Mon, D-Mon, Mon-DD  (e.g. 01-Nov, 1-Nov, Nov-01)
  const m = s.match(/^(\d{1,2})[\/\-]([a-z]{3})/i) || s.match(/^([a-z]{3})[\/\-](\d{1,2})/i);
  if (m) {
    let day, monStr;
    if (/^\d/.test(m[0])) { day = parseInt(m[1]); monStr = m[2].toLowerCase(); }
    else                   { monStr = m[1].toLowerCase(); day = parseInt(m[2]); }

    const monNum = MONTH_NAMES[monStr];
    if (!monNum) return null;

    // If targetMonth provided, only accept columns matching that month
    if (targetMonth) {
      const [, tm] = targetMonth.split('-').map(Number);
      if (monNum !== tm) return null;
    }

    if (day >= 1 && day <= 31) return day;
  }

  return null;
}

// Non-day summary columns to skip
const SUMMARY_HEADERS = new Set([
  'present','absent','leave','extrawork','ew','ewo','holiday','halfday','hd',
  'remarks','remark','note','notes','total','working','salary','ctc',
]);

function isSummaryHeader(cell) {
  const s = norm(cell).replace(/[\s\(\)\/\-]/g, '');
  return SUMMARY_HEADERS.has(s) || s.startsWith('remark') || s.startsWith('total') || s.startsWith('extra');
}

function parseMonthlyAttendance(buffer, month) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

  if (!raw.length) return { records: [], warnings: ['Sheet is empty'] };

  const [year, mon] = month.split('-').map(Number);
  const daysInMonth = new Date(year, mon, 0).getDate();

  // Find header row — first row containing at least 2 day-like columns
  let headerIdx = 0;
  for (let i = 0; i < Math.min(raw.length, 5); i++) {
    const dayCount = raw[i].filter((c) => parseDayHeader(c, month) !== null).length;
    if (dayCount >= 2) { headerIdx = i; break; }
  }

  const header = raw[headerIdx];

  // Find name column — header containing 'name' or 'employee', fallback col 1
  let nameCol = 1;
  for (let c = 0; c < header.length; c++) {
    const h = norm(header[c]);
    if (h.includes('name') || h.includes('employee')) { nameCol = c; break; }
  }

  // Build col → day map, stop at first summary column after day columns start
  const dayColMap = {};
  let dayColsSeen = false;
  for (let c = 0; c < header.length; c++) {
    if (c === nameCol) continue;
    const day = parseDayHeader(header[c], month);
    if (day !== null && day <= daysInMonth) {
      dayColMap[c] = day;
      dayColsSeen = true;
    } else if (dayColsSeen && isSummaryHeader(header[c])) {
      break; // stop — rest are summary columns
    }
  }

  const records = [];
  const warnings = [];

  for (let i = headerIdx + 1; i < raw.length; i++) {
    const row = raw[i];
    const rawName = String(row[nameCol] ?? '').trim();
    if (!rawName) continue;
    const name = stripSalutation(rawName);

    for (const [colStr, day] of Object.entries(dayColMap)) {
      const col = Number(colStr);
      const raw_val = row[col];
      if (empty(raw_val)) continue;

      const status = STATUS_MAP[norm(raw_val)];
      if (!status) {
        // Silently skip non-status text (e.g. "NEW JOINING" spread across cells)
        continue;
      }

      const dd = String(day).padStart(2, '0');
      const mm = String(mon).padStart(2, '0');
      records.push({ name, date: `${year}-${mm}-${dd}`, status });
    }
  }

  return { records, warnings };
}

module.exports = { parseMonthlyAttendance };
