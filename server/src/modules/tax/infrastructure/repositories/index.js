'use strict';

module.exports = {
  ...require('./taxCommon.repository'),
  ...require('./taxConfig.repository'),
  ...require('./taxProcessing.repository')
};
