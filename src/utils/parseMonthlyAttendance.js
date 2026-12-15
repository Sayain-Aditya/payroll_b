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
 * Handles:
 *   - Plain integer 1–31
 *   - DD-Mon / D-Mon / Mon-DD  (e.g. 01-Dec, 1-Dec, Dec-01)
 *   - Excel date serial numbers (XLSX reads date cells as JS Date objects
 *     when cellDates:true, or as numbers when cellDates:false)
 *   - JS Date objects
 */
function parseDayHeader(cell, targetMonth) {
  if (cell == null || cell === '') return null;

  // JS Date (when cellDates:true)
  if (cell instanceof Date) {
    const day = cell.getDate();
    if (targetMonth) {
      const [ty, tm] = targetMonth.split('-').map(Number);
      if (cell.getFullYear() !== ty || cell.getMonth() + 1 !== tm) return null;
    }
    return day >= 1 && day <= 31 ? day : null;
  }

  const s = String(cell).trim();
  if (!s) return null;

  // Plain integer: 1–31
  const n = Number(s);
  if (Number.isInteger(n) && n >= 1 && n <= 31) return n;

  // Excel date serial (large integer like 46023)
  // XLSX serial: days since 1900-01-01 (with Lotus 1-2-3 leap-year bug)
  if (Number.isInteger(n) && n > 31) {
    try {
      const d = XLSX.SSF.parse_date_code(n);
      if (d) {
        if (targetMonth) {
          const [ty, tm] = targetMonth.split('-').map(Number);
          if (d.y !== ty || d.m !== tm) return null;
        }
        return d.d >= 1 && d.d <= 31 ? d.d : null;
      }
    } catch { /* not a date serial */ }
  }

  // Date-like string: DD-Mon, D-Mon, Mon-DD  (e.g. 01-Dec, 1-Dec, Dec-01)
  const m = s.match(/^(\d{1,2})[\/-]([a-z]{3})/i) || s.match(/^([a-z]{3})[\/-](\d{1,2})/i);
  if (m) {
    let day, monStr;
    if (/^\d/.test(m[0])) { day = parseInt(m[1]); monStr = m[2].toLowerCase(); }
    else                   { monStr = m[1].toLowerCase(); day = parseInt(m[2]); }

    const monNum = MONTH_NAMES[monStr];
    if (!monNum) return null;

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
  const s = norm(cell).replace(/[\s()\/-]/g, '');
  return SUMMARY_HEADERS.has(s) || s.startsWith('remark') || s.startsWith('total');
}

function parseMonthlyAttendance(buffer, month) {
  // Read twice: once with cellDates:true to get JS Date objects for date headers,
  // once with cellDates:false (raw) for status values (so 'P','A' stay as strings)
  const wbDates = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const wbRaw   = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const wsDates = wbDates.Sheets[wbDates.SheetNames[0]];
  const wsRaw   = wbRaw.Sheets[wbRaw.SheetNames[0]];

  const rawDates = XLSX.utils.sheet_to_json(wsDates, { header: 1, defval: '' });
  const rawVals  = XLSX.utils.sheet_to_json(wsRaw,   { header: 1, defval: '' });

  if (!rawDates.length) return { records: [], warnings: ['Sheet is empty'] };

  const [year, mon] = month.split('-').map(Number);
  const daysInMonth = new Date(year, mon, 0).getDate();

  // Find header row — first row (within first 5) with at least 2 day-like columns
  let headerIdx = 0;
  for (let i = 0; i < Math.min(rawDates.length, 5); i++) {
    const dayCount = rawDates[i].filter((c) => parseDayHeader(c, month) !== null).length;
    if (dayCount >= 2) { headerIdx = i; break; }
  }

  const header = rawDates[headerIdx];

  // Find name column — header containing 'name' or 'employee', fallback col 1
  let nameCol = 1;
  for (let c = 0; c < header.length; c++) {
    const h = norm(header[c]);
    if (h.includes('name') || h.includes('employee')) { nameCol = c; break; }
  }

  // Build col → day map
  const dayColMap = {};
  let dayColsSeen = false;
  for (let c = 0; c < header.length; c++) {
    if (c === nameCol) continue;
    const day = parseDayHeader(header[c], month);
    if (day !== null && day <= daysInMonth) {
      dayColMap[c] = day;
      dayColsSeen = true;
    } else if (dayColsSeen && isSummaryHeader(header[c])) {
      break;
    }
  }

  const records = [];
  const warnings = [];

  for (let i = headerIdx + 1; i < rawVals.length; i++) {
    const row = rawVals[i];
    const rawName = String(row[nameCol] ?? '').trim();
    if (!rawName) continue;
    const name = stripSalutation(rawName);

    for (const [colStr, day] of Object.entries(dayColMap)) {
      const col = Number(colStr);
      const raw_val = row[col];
      if (empty(raw_val)) continue;

      const status = STATUS_MAP[norm(raw_val)];
      if (!status) continue;

      const dd = String(day).padStart(2, '0');
      const mm = String(mon).padStart(2, '0');
      records.push({ name, date: `${year}-${mm}-${dd}`, status });
    }
  }

  return { records, warnings };
}

module.exports = { parseMonthlyAttendance };
