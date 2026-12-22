'use strict';

const { registerHrRoutes } = require('./api/hr.routes');
const hrService = require('./application/hr.service');
const hrDomain = require('./domain');

module.exports = {
  registerHrRoutes,
  hrService,
  hrDomain
};
