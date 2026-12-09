const Payslip = require('../models/Payslip');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');

// GET /api/payslips?month=YYYY-MM
exports.list = asyncHandler(async (req, res) => {
  const filter = {};
  if (req.query.month) filter.month = req.query.month;
  const payslips = await Payslip.find(filter).sort({ createdAt: -1 }).lean();
  res.json({ payslips });
});

// POST /api/payslips
exports.create = asyncHandler(async (req, res) => {
  const { month, name } = req.body;
  if (!month || !name) throw new ApiError(400, 'month and name are required');
  const payslip = await Payslip.create(req.body);
  res.status(201).json(payslip.toJSON());
});

// PUT /api/payslips/:id
exports.update = asyncHandler(async (req, res) => {
  const payslip = await Payslip.findByIdAndUpdate(req.params.id, { $set: req.body }, { new: true, runValidators: true });
  if (!payslip) throw new ApiError(404, 'Payslip not found');
  res.json(payslip.toJSON());
});

// DELETE /api/payslips/:id
exports.remove = asyncHandler(async (req, res) => {
  const payslip = await Payslip.findByIdAndDelete(req.params.id);
  if (!payslip) throw new ApiError(404, 'Payslip not found');
  res.json({ ok: true });
});
