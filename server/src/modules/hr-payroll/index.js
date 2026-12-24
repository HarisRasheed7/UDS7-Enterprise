'use strict';

const { registerHrPayrollRoutes } = require('./api/hrPayroll.routes');
const hrPayrollService = require('./application/hrPayroll.service');
const hrPayrollDomain = require('./domain');

module.exports = {
  registerHrPayrollRoutes,
  hrPayrollService,
  hrPayrollDomain
};
