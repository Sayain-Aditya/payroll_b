const router = require('express').Router();
const upload = require('../middleware/upload');
const c = require('../controllers/dailyAttendanceController');

router.get('/employee/:id', c.getEmployeeCalendar);
router.post('/sync', c.syncMonth);
router.post('/import', upload.single('file'), c.importMonthlyAttendance);
router.get('/', c.getDaily);
router.post('/', c.saveDaily);

module.exports = router;
