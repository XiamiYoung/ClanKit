'use strict'

class ClaudeSubscriptionError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} message
   * @param {{ resetsAt?: number }} [details] resetsAt is in epoch seconds
   */
  constructor(code, message, { resetsAt } = {}) {
    super(message)
    this.name = 'ClaudeSubscriptionError'
    this.code = code
    this.resetsAt = resetsAt ?? null
  }
}

module.exports = { ClaudeSubscriptionError }
