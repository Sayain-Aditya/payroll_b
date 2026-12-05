const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema({
  companyName:       { type: String, default: 'PayrollDesk' },
  deductionPerAbsent:{ type: Number, default: 1.5 },
  clAfterMonths:     { type: Number, default: 6 },
  clPerMonth:        { type: Number, default: 1 },
  workingDaysMode:   { type: String, default: 'actual' }, // 'actual' | 'fixed'
  fixedWorkingDays:  { type: Number, default: 26 },
  defaultDays:       { type: Number, default: 30 },
  depts:             { type: [String], default: ['Sales', 'Service', 'Admin', 'HR', 'Account'] },
}, { timestamps: true });

module.exports = mongoose.model('Settings', settingsSchema);
