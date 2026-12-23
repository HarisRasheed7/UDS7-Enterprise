'use strict';

const { registerHrTimeRoutes } = require('./api/hrTime.routes');
const hrTimeService = require('./application/hrTime.service');
const hrTimeDomain = require('./domain');

module.exports = {
  registerHrTimeRoutes,
  hrTimeService,
  hrTimeDomain
};
