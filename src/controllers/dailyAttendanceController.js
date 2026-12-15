const mongoose = require('mongoose');
const DailyAttendance = require('../models/DailyAttendance');
const Employee = require('../models/Employee');
const { getSheetModel } = require('../models/Sheet');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { autoCl, daysInMonth, getSettings } = require('../utils/calc');

const { parseMonthlyAttendance } = require('../utils/parseMonthlyAttendance');

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const assertDate = (d) => {
  if (!DATE_RE.test(d || '')) throw new ApiError(400, 'date is required in YYYY-MM-DD format');
};

// GET /api/daily?date=YYYY-MM-DD&dept=&company=
exports.getDaily = asyncHandler(async (req, res) => {
  const { date, dept, company } = req.query;
  assertDate(date);

  const empFilter = { deletedAt: null };
  if (dept) empFilter.dept = dept;
  if (company) empFilter.company = company;

  const [employees, records] = await Promise.all([
    Employee.find(empFilter).sort({ name: 1 }).lean(),
    DailyAttendance.find({ date }).lean(),
  ]);

  const map = Object.fromEntries(records.map((r) => [String(r.employee), r.status]));

  const data = employees.map((e) => ({
    employeeId: String(e._id),
    name: e.name,
    designation: e.designation,
    dept: e.dept,
    company: e.company,
    status: map[String(e._id)] || null,
  }));

  res.json({ date, count: data.length, data });
});

// POST /api/daily   body: { date, records: [{ employeeId, status }] }
exports.saveDaily = asyncHandler(async (req, res) => {
  const { date, records } = req.body;
  assertDate(date);
  if (!Array.isArray(records) || !records.length) throw new ApiError(400, 'records array is required');

  const VALID = ['present', 'absent', 'leave', 'halfday', 'holiday', 'extrawork'];
  const toSet    = [];
  const toDelete = [];

  for (const { employeeId, status } of records) {
    if (!employeeId) throw new ApiError(400, 'employeeId is required in each record');
    if (status === null || status === undefined) {
      toDelete.push(new mongoose.Types.ObjectId(employeeId));
    } else {
      if (!VALID.includes(status)) throw new ApiError(400, `Invalid status "${status}"`);
      toSet.push({ employeeId, status });
    }
  }

  const ops = [
    ...toSet.map(({ employeeId, status }) => ({
      updateOne: {
        filter: { employee: new mongoose.Types.ObjectId(employeeId), date },
        update: { $set: { status } },
        upsert: true,
      },
    })),
    ...toDelete.map((empObjId) => ({
      deleteOne: { filter: { employee: empObjId, date } },
    })),
  ];

  if (ops.length) await DailyAttendance.bulkWrite(ops);

  const month = date.slice(0, 7);
  const affectedIds = [...new Set(records.map((r) => r.employeeId))];
  await syncSheetFromDaily(month, affectedIds);

  res.json({ date, synced: affectedIds.length });
});

// Aggregate daily records for a month and upsert Sheet rows
// forceAll=true ignores manualOverride (used when user explicitly clicks Sync)
async function syncSheetFromDaily(month, employeeIds, forceAll = false) {
  const objIds = employeeIds.map((id) => new mongoose.Types.ObjectId(id));

  const [daily, emps, settings] = await Promise.all([
    DailyAttendance.find({
      employee: { $in: objIds },
      date: { $gte: `${month}-01`, $lte: `${month}-31` },
    }).lean(),
    Employee.find({ _id: { $in: objIds } }).lean(),
    getSettings(),
  ]);

  // group by employee
  const byEmp = {};
  for (const r of daily) {
    const eid = String(r.employee);
    if (!byEmp[eid]) byEmp[eid] = [];
    byEmp[eid].push(r.status);
  }

  const empMap = Object.fromEntries(emps.map((e) => [String(e._id), e]));
  const Sheet = getSheetModel(month);
  const day = settings.defaultDays ?? 30;

  // only fetch override map when not forcing all (to skip locked rows)
  let overrideMap = {};
  if (!forceAll) {
    const existingRows = await Sheet.find({ employeeId: { $in: objIds } }, 'employeeId manualOverride').lean();
    overrideMap = Object.fromEntries(existingRows.map((r) => [String(r.employeeId), r.manualOverride]));
  }

  const ops = [];
  for (const eid of employeeIds) {
    if (!forceAll && overrideMap[eid]) continue;

    const statuses = byEmp[eid] || [];
    const holidayCount = statuses.filter((s) => s === 'holiday').length;
    const ewCount      = statuses.filter((s) => s === 'extrawork').length;
    const present      = statuses.filter((s) => s === 'present').length
                       + statuses.filter((s) => s === 'halfday').length * 0.5;
    const leave        = statuses.filter((s) => s === 'leave').length;
    const absent       = statuses.filter((s) => s === 'absent').length;
    const emp = empMap[eid];
    const cl  = emp ? autoCl(emp.doj, month, settings) : 0;
    const ctc = emp?.ctc ?? 0;

    ops.push({
      updateOne: {
        filter: { employeeId: new mongoose.Types.ObjectId(eid) },
        update: { $set: { month, present, leave, absent, ew: ewCount, holiday: holidayCount, absentOverride: null, day, cl, ctc, deletedAt: null, ...(forceAll && { manualOverride: false }) } },
        upsert: true,
      },
    });
  }

  if (ops.length) await Sheet.bulkWrite(ops, { ordered: false });
}

// GET /api/daily/employee/:id?month=YYYY-MM  -> calendar data for one employee
exports.getEmployeeCalendar = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { month } = req.query;
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError(400, 'month is required in YYYY-MM format');

  const records = await DailyAttendance.find({
    employee: id,
    date: { $gte: `${month}-01`, $lte: `${month}-31` },
  }).lean();

  const calendar = Object.fromEntries(records.map((r) => [r.date, r.status]));
  res.json({ employeeId: id, month, calendar });
});

// POST /api/daily/import  multipart: file, month
exports.importMonthlyAttendance = asyncHandler(async (req, res) => {
  const { month } = req.body;
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError(400, 'month is required in YYYY-MM format');
  if (!req.file) throw new ApiError(400, 'Excel file is required (field name: file)');

  const { records, warnings } = parseMonthlyAttendance(req.file.buffer, month);
  if (!records.length) throw new ApiError(400, 'No attendance records found in the sheet');

  // Resolve employee names → IDs (exact → case-insensitive → word-subset match)
  const names = [...new Set(records.map((r) => r.name))];
  const emps = await Employee.find({ deletedAt: null }, '_id name').lean();
  const nameToId = {};
  for (const name of names) {
    const lower = name.toLowerCase();
    const words = lower.split(/\s+/).filter(Boolean);
    const match =
      emps.find((e) => e.name.toLowerCase() === lower) ||
      emps.find((e) => e.name.toLowerCase().includes(lower)) ||
      emps.find((e) => words.every((w) => e.name.toLowerCase().includes(w))) ||
      emps.find((e) => {
        const eWords = e.name.toLowerCase().split(/\s+/);
        return words.some((w) => w.length >= 3 && eWords.some((ew) => ew.startsWith(w) || w.startsWith(ew)));
      });
    if (match) nameToId[name] = String(match._id);
  }

  const ops = [];
  const skipped = [];
  for (const { name, date, status } of records) {
    const empId = nameToId[name];
    if (!empId) { skipped.push(name); continue; }
    ops.push({
      updateOne: {
        filter: { employee: new mongoose.Types.ObjectId(empId), date },
        update: { $set: { status } },
        upsert: true,
      },
    });
  }

  if (ops.length) await DailyAttendance.bulkWrite(ops);

  // Sync sheet for all affected employees
  const affectedIds = [...new Set(Object.values(nameToId))];
  if (affectedIds.length) await syncSheetFromDaily(month, affectedIds, false);

  const uniqueSkipped = [...new Set(skipped)];
  if (uniqueSkipped.length) warnings.push(`${uniqueSkipped.length} employee(s) not found: ${uniqueSkipped.slice(0, 3).join(', ')}${uniqueSkipped.length > 3 ? '…' : ''}`);

  res.json({ month, total: ops.length, employees: affectedIds.length, warnings });
});

// POST /api/daily/sync?month=YYYY-MM&company=  -> re-aggregate entire month into Sheet
exports.syncMonth = asyncHandler(async (req, res) => {
  const { month, company } = req.query;
  if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError(400, 'month is required in YYYY-MM format');

  const [distinctIds, companyEmps] = await Promise.all([
    DailyAttendance.find({ date: { $gte: `${month}-01`, $lte: `${month}-31` } }).distinct('employee'),
    company ? Employee.find({ company, deletedAt: null }, '_id').lean() : null,
  ]);

  if (!distinctIds.length) return res.json({ month, synced: 0 });

  let employeeIds = distinctIds.map((id) => String(id));

  if (company && companyEmps) {
    const companySet = new Set(companyEmps.map((e) => String(e._id)));
    employeeIds = employeeIds.filter((id) => companySet.has(id));
  }

  if (!employeeIds.length) return res.json({ month, synced: 0 });

  await syncSheetFromDaily(month, employeeIds, false);
  res.json({ month, synced: employeeIds.length });
});
