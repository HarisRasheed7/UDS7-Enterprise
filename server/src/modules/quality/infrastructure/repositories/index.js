'use strict';

const qmCommon = require('./qmCommon.repository');
const qmQuality = require('./qmQuality.repository');

module.exports = {
  ...qmCommon,
  ...qmQuality
};
