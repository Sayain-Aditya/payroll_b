const Holiday = require('../models/Holiday');
const Employee = require('../models/Employee');
const { getSheetModel } = require('../models/Sheet');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { parseExcel } = require('../utils/parseExcel');
const { autoCl, calcRow, getSettings } = require('../utils/calc');

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const assertMonth = (m) => {
  if (!MONTH_RE.test(m || '')) throw new ApiError(400, 'month is required in YYYY-MM format');
};

// GET /api/sheet?month=YYYY-MM
exports.getSheet = asyncHandler(async (req, res) => {
  assertMonth(req.query.month);
  const Sheet = getSheetModel(req.query.month);
  const [rows, settings] = await Promise.all([
    Sheet.find({ deletedAt: null }, '-deletedAt -createdAt -updatedAt -__v').sort({ createdAt: 1 }).lean(),
    getSettings(),
  ]);
  const empIds = [...new Set(rows.map((r) => String(r.employeeId)))];
  const emps = await Employee.find({ _id: { $in: empIds } }, 'name designation dept place doj ctc company').lean();
  const empMap = Object.fromEntries(emps.map((e) => [String(e._id), e]));
  res.json({ rows: rows.map((r, i) => calcRow(mergeRow(r, empMap[String(r.employeeId)], i + 1, req.query.month), settings)) });
});

// POST /api/sheet/add   body: { month, employeeIds: [] }
exports.addToSheet = asyncHandler(async (req, res) => {
  const { month, employeeIds } = req.body;
  assertMonth(month);
  if (!Array.isArray(employeeIds) || !employeeIds.length) throw new ApiError(400, 'employeeIds array is required');
  const Sheet = getSheetModel(month);
  const [emps, settings, holidayCount] = await Promise.all([
    Employee.find({ _id: { $in: employeeIds } }).lean({ transform: false }),
    getSettings(),
    Holiday.countDocuments({ month }),
  ]);
  const empMap = Object.fromEntries(emps.map((e) => [String(e._id), e]));
  const day = settings.defaultDays ?? 30;

  const added = [];
  for (const eid of employeeIds) {
    const emp = empMap[eid];
    if (!emp) continue;
    const cl = autoCl(emp.doj, month, settings);
    try {
      const row = await Sheet.create({ employeeId: eid, month, ctc: emp.ctc, day, present: 0, leave: 0, ew: 0, cl, absent: 0, holiday: holidayCount, manualOverride: true });
      added.push(mergeRow(row.toObject(), emp, 0, month));
    } catch (e) {
      if (e.code === 11000) {
        const restored = await Sheet.findOneAndUpdate(
          { employeeId: eid },
          { $set: { deletedAt: null, ctc: emp.ctc, day, present: 0, leave: 0, ew: 0, cl, absent: 0, manualOverride: true } },
          { new: true }
        );
        if (restored) added.push(mergeRow(restored.toObject(), emp, 0, month));
        continue;
      }
      throw e;
    }
  }

  const allRows = await Sheet.find({ deletedAt: null }).sort({ createdAt: 1 }).lean({ transform: false });
  const allEmpIds = [...new Set(allRows.map((r) => String(r.employeeId)))];
  const allEmps = await Employee.find({ _id: { $in: allEmpIds } }).lean({ transform: false });
  const allEmpMap = Object.fromEntries(allEmps.map((e) => [String(e._id), e]));
  const addedIds = new Set(added.map((r) => r.id));
  const result = allRows
    .map((r, i) => calcRow(mergeRow(r, allEmpMap[String(r.employeeId)], i + 1, month), settings))
    .filter((r) => addedIds.has(r.id));

  res.status(201).json({ rows: result });
});

// PUT /api/sheet/:id
exports.updateRow = asyncHandler(async (req, res) => {
  assertMonth(req.query.month || req.body.month || '');
  const month = req.query.month || req.body.month;
  const Sheet = getSheetModel(month);
  const row = await Sheet.findById(req.params.id);
  if (!row) throw new ApiError(404, 'Row not found');

  const NUM_FIELDS = ['ctc', 'day', 'present', 'leave', 'ew', 'cl', 'absent', 'absentOverride', 'holiday'];
  for (const k of NUM_FIELDS) {
    if (!(k in req.body)) continue;
    const n = Number(req.body[k]);
    if (!Number.isFinite(n) || n < 0) throw new ApiError(400, `${k} must be a non-negative number`);
    row[k] = n;
  }
  if ('remark' in req.body) row.remark = String(req.body.remark ?? '').slice(0, 300);
  row.manualOverride = true;
  await row.save();

  const [emp, settings] = await Promise.all([
    Employee.findById(row.employeeId).lean({ transform: false }),
    getSettings(),
  ]);
  res.json(calcRow(mergeRow(row.toObject(), emp, null, month), settings));
});

// POST /api/sheet/:id/override
exports.setOverride = asyncHandler(async (req, res) => {
  assertMonth(req.query.month || '');
  const Sheet = getSheetModel(req.query.month);
  const row = await Sheet.findByIdAndUpdate(req.params.id, { $set: { manualOverride: true } }, { new: true });
  if (!row) throw new ApiError(404, 'Row not found');
  const [emp, settings] = await Promise.all([Employee.findById(row.employeeId).lean({ transform: false }), getSettings()]);
  res.json(calcRow(mergeRow(row.toObject(), emp, null, req.query.month), settings));
});

// DELETE /api/sheet/:id/override
exports.resetOverride = asyncHandler(async (req, res) => {
  assertMonth(req.query.month || '');
  const Sheet = getSheetModel(req.query.month);
  const row = await Sheet.findByIdAndUpdate(req.params.id, { $set: { manualOverride: false } }, { new: true });
  if (!row) throw new ApiError(404, 'Row not found');
  const [emp, settings] = await Promise.all([Employee.findById(row.employeeId).lean({ transform: false }), getSettings()]);
  res.json(calcRow(mergeRow(row.toObject(), emp, null, req.query.month), settings));
});

// POST /api/sheet/bulk-lock?month=YYYY-MM  body: { ids, lock: true|false }
exports.bulkOverride = asyncHandler(async (req, res) => {
  assertMonth(req.query.month || '');
  const { ids, lock } = req.body;
  if (!Array.isArray(ids) || !ids.length) throw new ApiError(400, 'ids array is required');
  const Sheet = getSheetModel(req.query.month);
  await Sheet.updateMany({ _id: { $in: ids } }, { $set: { manualOverride: !!lock } });
  res.json({ ok: true, updated: ids.length });
});

// DELETE /api/sheet/:id  (soft delete)
exports.deleteRow = asyncHandler(async (req, res) => {
  assertMonth(req.query.month || '');
  const Sheet = getSheetModel(req.query.month);
  const row = await Sheet.findOneAndUpdate({ _id: req.params.id, deletedAt: null }, { $set: { deletedAt: new Date() } });
  if (!row) throw new ApiError(404, 'Row not found');
  res.json({ ok: true });
});

// POST /api/sheet/import   multipart: file, month
exports.importExcel = asyncHandler(async (req, res) => {
  assertMonth(req.body.month);
  if (!req.file) throw new ApiError(400, 'Excel file is required (field name: file)');
  const month = req.body.month;
  const Sheet = getSheetModel(month);
  const settings = await getSettings();

  const { rows, warnings } = parseExcel(req.file.buffer, req.body.company || '');
  if (!rows.length) throw new ApiError(400, 'No employee rows found in the sheet');

  const empDocs = await Promise.all(rows.map((p) =>
    Employee.findOneAndUpdate(
      { name: p.name },
      { $set: { designation: p.designation || '', dept: p.dept || '', place: p.place || '', ...(p.company && { company: p.company }), ...(p.ctc != null && { ctc: p.ctc }), ...(p.doj && { doj: p.doj }), ...(p.bankName && { bankName: p.bankName }), ...(p.accountNo && { accountNo: p.accountNo }), ...(p.ifsc && { ifsc: p.ifsc }), deletedAt: null } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    )
  ));

  let created = 0, updated = 0;
  await Promise.all(rows.map(async (p, i) => {
    const emp = empDocs[i];
    const day = p.day ?? settings.defaultDays ?? 30;
    const cl = p.cl ?? autoCl(emp.doj, month, settings);
    const present = p.present ?? 0;
    const leave = p.leave ?? 0;
    const ew = p.ew ?? 0;
    const absent = p.absent ?? 0;
    const ctc = p.ctc ?? emp.ctc;
    const result = await Sheet.findOneAndUpdate(
      { employeeId: emp._id },
      { $set: { month, ctc, day, present, leave, ew, cl, absent, manualOverride: true } },
      { upsert: true, new: true, includeResultMetadata: true }
    );
    result.lastErrorObject?.updatedExisting ? updated++ : created++;
  }));

  res.status(201).json({ total: rows.length, created, updated, warnings });
});

// ---- helper ----
function mergeRow(row, emp, srNo, month) {
  return {
    id: String(row._id),
    employeeId: String(row.employeeId),
    month: row.month || month,
    ctc: row.ctc,
    day: row.day,
    present: row.present,
    leave: row.leave,
    ew: row.ew,
    cl: row.cl,
    absent: row.absent,
    absentOverride: row.absentOverride ?? null,
    holiday: row.holiday ?? 0,
    manualOverride: row.manualOverride ?? true,
    remark: row.remark ?? '',
    srNo,
    name: emp?.name ?? '',
    designation: emp?.designation ?? '',
    dept: emp?.dept ?? '',
    place: emp?.place ?? '',
    doj: emp?.doj ?? '',
    company: emp?.company ?? '',
  };
}
