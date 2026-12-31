'use strict';

const scmService = require('./application/scm.service');
const { registerScmRoutes } = require('./api/scm.routes');

module.exports = {
  ...scmService,
  registerScmRoutes
};
