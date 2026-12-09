const mongoose = require('mongoose');

const payslipSchema = new mongoose.Schema({
  month:         { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
  source:        { type: String, enum: ['manual', 'auto'], default: 'manual' },
  name:          { type: String, required: true },
  designation:   { type: String, default: '' },
  dept:          { type: String, default: '' },
  place:         { type: String, default: '' },
  company:       { type: String, default: '' },
  ctc:           { type: Number, default: 0 },
  paidDays:      { type: Number, default: 0 },
  leaveDays:     { type: Number, default: 0 },
  absentDays:    { type: Number, default: 0 },
  ew:            { type: Number, default: 0 },
  ewPay:         { type: Number, default: 0 },
  basic:         { type: Number, default: 0 },
  hra:           { type: Number, default: 0 },
  conveyance:    { type: Number, default: 0 },
  special:       { type: Number, default: 0 },
  grossEarnings: { type: Number, default: 0 },
  pf:            { type: Number, default: 0 },
  incomeTax:     { type: Number, default: 0 },
  leaveDeduction:{ type: Number, default: 0 },
  totalDeductions:{ type: Number, default: 0 },
  netPay:        { type: Number, default: 0 },
  customFields:  { type: [{ id: Number, label: String, amount: Number, type: { type: String, enum: ['earning','deduction'] } }], default: [] },
}, { timestamps: true });

payslipSchema.set('toJSON', {
  transform: (_, obj) => {
    obj.id = String(obj._id);
    delete obj._id;
    delete obj.__v;
    return obj;
  },
});

module.exports = mongoose.model('Payslip', payslipSchema, 'payslips');
