const { GRANTS } = require('./constants')

function grantForSendMessage({ isGroup } = {}) {
  return isGroup === false ? GRANTS.INTERACTIVE_CHAT : null
}

module.exports = { grantForSendMessage }
