const Employee = require('../models/Employee');
const { getSheetModel } = require('../models/Sheet');
const mongoose = require('mongoose');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { calcRow, getSettings } = require('../utils/calc');

// soft-delete or restore this employee's rows across ALL monthly sheet collections
async function updateAllSheets(employeeId, update) {
  const collections = await mongoose.connection.db.listCollections().toArray();
  const sheetCols = collections.map((c) => c.name).filter((n) => n.startsWith('sheet_'));
  await Promise.all(sheetCols.map((col) => {
    const month = col.replace('sheet_', '').replace('_', '-');
    return getSheetModel(month).updateMany({ employeeId }, { $set: update });
  }));
}

// GET /api/employees
exports.listEmployees = asyncHandler(async (req, res) => {
  const filter = { deletedAt: null, ...(req.query.dept ? { dept: req.query.dept } : {}) };
  const data = await Employee.find(filter, '-deletedAt -createdAt -updatedAt -__v').sort({ name: 1 }).lean();
  res.json({ data: data.map(toEmp) });
});

// POST /api/employees
exports.createEmployee = asyncHandler(async (req, res) => {
  const { name, designation = '', dept = '', place = '', ctc = 0, doj = '', bankName = '', accountNo = '', ifsc = '', company = '', remark = '' } = req.body;
  if (!String(name || '').trim()) throw new ApiError(400, 'Name is required');
  const existing = await Employee.findOne({ name: name.trim() });
  if (existing && existing.deletedAt) {
    existing.set({ designation, dept, place, ctc: Number(ctc) || 0, doj, bankName, accountNo, ifsc, company, remark, deletedAt: null });
    await existing.save();
    return res.status(201).json(toEmp(existing.toJSON()));
  }
  const emp = await Employee.create({ name: name.trim(), designation, dept, place, ctc: Number(ctc) || 0, doj, bankName, accountNo, ifsc, company, remark });
  res.status(201).json(toEmp(emp.toJSON()));
});

// PUT /api/employees/:id
exports.updateEmployee = asyncHandler(async (req, res) => {
  const allowed = ['name', 'designation', 'dept', 'place', 'ctc', 'doj', 'bankName', 'accountNo', 'ifsc', 'company', 'remark'];
  const update = {};
  for (const k of allowed) if (k in req.body) update[k] = req.body[k];
  if (update.ctc != null) update.ctc = Number(update.ctc) || 0;
  const emp = await Employee.findByIdAndUpdate(req.params.id, { $set: update }, { new: true, runValidators: true });
  if (!emp) throw new ApiError(404, 'Employee not found');
  res.json(toEmp(emp.toJSON()));
});

// DELETE /api/employees/:id  (soft delete)
exports.deleteEmployee = asyncHandler(async (req, res) => {
  const emp = await Employee.findOneAndUpdate(
    { _id: req.params.id, deletedAt: null },
    { $set: { deletedAt: new Date() } },
    { new: true }
  );
  if (!emp) throw new ApiError(404, 'Employee not found');
  // Soft-delete all sheet rows for this employee too
  await updateAllSheets(req.params.id, { deletedAt: new Date() });
  res.json({ ok: true });
});

// POST /api/employees/:id/restore
exports.restoreEmployee = asyncHandler(async (req, res) => {
  const emp = await Employee.findOneAndUpdate(
    { _id: req.params.id, deletedAt: { $ne: null } },
    { $set: { deletedAt: null } },
    { new: true }
  );
  if (!emp) throw new ApiError(404, 'Deleted employee not found');
  await updateAllSheets(req.params.id, { deletedAt: null });
  res.json(toEmp(emp.toJSON()));
});

// GET /api/employees/:id/history
exports.getHistory = asyncHandler(async (req, res) => {
  const emp = await Employee.findById(req.params.id, '-deletedAt -createdAt -updatedAt -__v').lean();
  if (!emp) throw new ApiError(404, 'Employee not found');

  const collections = await mongoose.connection.db.listCollections().toArray();
  const sheetCols = collections.map((c) => c.name).filter((n) => n.startsWith('sheet_'));
  const settings = await getSettings();

  const allRows = (await Promise.all(
    sheetCols.map((col) => {
      const month = col.replace('sheet_', '').replace('_', '-');
      return getSheetModel(month).find({ employeeId: req.params.id, deletedAt: null }).lean();
    })
  )).flat().sort((a, b) => b.month?.localeCompare(a.month));

  res.json({ rows: allRows.map((r) => calcRow(mergeEmp(r, emp), settings)) });
});

// ---- helpers ----
function toEmp(e) {
  return {
    id: String(e._id || e.id),
    name: e.name, designation: e.designation, dept: e.dept,
    place: e.place, ctc: e.ctc, doj: e.doj,
    bankName: e.bankName || '', accountNo: e.accountNo || '', ifsc: e.ifsc || '',
    company: e.company || '', remark: e.remark || '',
  };
}

function mergeEmp(row, emp) {
  return {
    id: String(row._id),
    employeeId: String(row.employeeId),
    month: row.month,
    ctc: row.ctc,
    day: row.day,
    present: row.present,
    leave: row.leave,
    ew: row.ew,
    cl: row.cl,
    absent: row.absent,
    absentOverride: row.absentOverride ?? null,
    holiday: row.holiday ?? 0,
    remark: row.remark ?? '',
    name: emp.name,
    designation: emp.designation,
    dept: emp.dept,
    place: emp.place,
    doj: emp.doj,
    company: emp.company || '',
    bankName: emp.bankName || '', accountNo: emp.accountNo || '', ifsc: emp.ifsc || '',
  };
}
