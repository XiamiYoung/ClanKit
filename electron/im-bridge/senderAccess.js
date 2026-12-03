/**
 * Who may talk to the agents through a messaging platform. A messaging turn runs without permission
 * prompts, so an empty list admits nobody.
 */
function isSenderAllowed(allowedUsers, ...identifiers) {
  if (!Array.isArray(allowedUsers)) return false
  return identifiers.some(id => !!id && allowedUsers.includes(id))
}

module.exports = { isSenderAllowed }
