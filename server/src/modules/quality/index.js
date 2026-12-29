'use strict';

const qmService = require('./application/qm.service');
const { registerQualityRoutes } = require('./api/quality.routes');

module.exports = {
  ...qmService,
  registerQualityRoutes
};
