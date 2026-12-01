'use strict'

// Shared contract of the Claude subscription provider. The entry points and the UI depend on these values.
const PROVIDER_TYPE = 'claude_subscription'

// A grant is handed to a loop by a main-process entry point; it is never read from loopConfig.
const GRANTS = Object.freeze({
  INTERACTIVE_CHAT: 'interactive-chat',
  MANUAL_COMPACTION: 'manual-compaction',
})

const ERROR_CODES = Object.freeze({
  NOT_INSTALLED: 'not_installed',
  VERSION_UNSUPPORTED: 'version_unsupported',
  NOT_SIGNED_IN: 'not_signed_in',
  NOT_SUBSCRIPTION: 'not_subscription',
  PREFLIGHT_FAILED: 'preflight_failed',
  POST_CHECK_FAILED: 'post_check_failed',
  USAGE_LIMIT: 'usage_limit',
  MODEL_UNAVAILABLE: 'model_unavailable',
  OVERLOADED: 'overloaded',
  NOT_PERMITTED: 'not_permitted',
  COMPACTION_UNSUPPORTED: 'compaction_unsupported',
  UNKNOWN: 'unknown',
})

module.exports = { PROVIDER_TYPE, GRANTS, ERROR_CODES }
