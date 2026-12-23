'use strict';

module.exports = {
  ...require('./timeCommon.repository'),
  ...require('./attendance.repository'),
  ...require('./leaveSnapshot.repository')
};
