'use strict';

const { registerProductionPlanningRoutes } = require('./api/productionPlanning.routes');
const ppService = require('./application/pp.service');
const ppDomain = require('./domain');

module.exports = {
  registerProductionPlanningRoutes,
  ppService,
  ppDomain
};
