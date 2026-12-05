const Settings = require('../models/Settings');

// cached settings — refreshed on each sync/sheet load
let _settings = null;

async function getSettings() {
  if (_settings) return _settings;
  let s = await Settings.findOne().lean();
  if (!s) s = await Settings.create({});
  _settings = s;
  return s;
}

// call this after settings are updated to bust cache
exports.clearSettingsCache = () => { _settings = null; };

exports.getSettings = getSettings;

exports.daysInMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};

exports.clEligible = (doj, month, settings) => {
  const clAfterMonths = settings?.clAfterMonths ?? 6;
  const [dy, dm, dd] = String(doj || '').slice(0, 10).split('-').map(Number);
  if (!dy) return false;
  const [y, m] = month.split('-').map(Number);
  let months = (y - dy) * 12 + (m - dm);
  if (new Date(y, m, 0).getDate() < dd) months -= 1;
  return months >= clAfterMonths;
};

exports.autoCl = (doj, month, settings) => {
  const clPerMonth = settings?.clPerMonth ?? 1;
  return exports.clEligible(doj, month, settings) ? clPerMonth : 0;
};

exports.calcRow = (r, settings) => {
  const deductionPerAbsent = settings?.deductionPerAbsent ?? 1.5;
  const workingDaysMode    = settings?.workingDaysMode ?? 'actual';
  const fixedWorkingDays   = settings?.fixedWorkingDays ?? 26;
  const n = (v) => Number(v) || 0;
  const day = workingDaysMode === 'fixed' ? fixedWorkingDays : n(r.day);

  const eligible = exports.clEligible(r.doj, r.month, settings);
  const cl       = eligible ? n(r.cl) : 0;
  const holiday  = n(r.holiday);

  const absent = r.absentOverride != null ? n(r.absentOverride) : n(r.absent);

  const totalWorking    = n(r.present) + n(r.ew) + cl + holiday;
  const dayDeduction    = n(r.leave) + absent * deductionPerAbsent;
  const totalAttendance = Math.max(0, day - dayDeduction);

  const perDay    = day > 0 ? n(r.ctc) / day : 0;
  const hasData   = n(r.present) + n(r.leave) + n(r.ew) + n(r.cl) + n(r.absent) > 0;
  const netSalary = hasData ? Math.max(0, Math.round(perDay * totalAttendance)) : 0;

  return { ...r, cl, absent, holiday, totalWorking, dayDeduction, totalAttendance, netSalary, clEligible: eligible };
};
