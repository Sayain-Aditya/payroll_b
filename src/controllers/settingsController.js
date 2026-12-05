const Settings = require('../models/Settings');
const asyncHandler = require('../utils/asyncHandler');
const { clearSettingsCache } = require('../utils/calc');

// GET /api/settings
exports.getSettings = asyncHandler(async (req, res) => {
  let s = await Settings.findOne();
  if (!s) s = await Settings.create({});
  res.json(toSettings(s));
});

// PUT /api/settings
exports.updateSettings = asyncHandler(async (req, res) => {
  const allowed = ['companyName', 'deductionPerAbsent', 'clAfterMonths', 'clPerMonth',
                   'workingDaysMode', 'fixedWorkingDays', 'defaultDays', 'depts'];
  const update = {};
  for (const k of allowed) if (k in req.body) update[k] = req.body[k];
  let s = await Settings.findOneAndUpdate({}, { $set: update }, { new: true, upsert: true });
  clearSettingsCache();
  res.json(toSettings(s));
});

function toSettings(s) {
  return {
    companyName:        s.companyName,
    deductionPerAbsent: s.deductionPerAbsent,
    clAfterMonths:      s.clAfterMonths,
    clPerMonth:         s.clPerMonth,
    workingDaysMode:    s.workingDaysMode,
    fixedWorkingDays:   s.fixedWorkingDays,
    defaultDays:        s.defaultDays,
    depts:              s.depts,
  };
}
