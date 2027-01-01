'use strict';

const logCommon = require('./logCommon.repository');
const logCore = require('./logCore.repository');

module.exports = {
  ...logCommon,
  ...logCore
};
