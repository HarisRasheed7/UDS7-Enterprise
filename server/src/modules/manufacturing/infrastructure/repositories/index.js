'use strict';

module.exports = {
  ...require('./mfgCommon.repository'),
  ...require('./mfgSetup.repository'),
  ...require('./mfgOrder.repository'),
  ...require('./mfgMrp.repository')
};
