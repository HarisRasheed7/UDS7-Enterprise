'use strict';

const scmPlanningEngine = require('./scmPlanningEngine');
const scmAnalyticsEngine = require('./scmAnalyticsEngine');

module.exports = {
  ...scmPlanningEngine,
  ...scmAnalyticsEngine
};
