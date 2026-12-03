// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { modeFor } = require('../codexPermissions')

describe('the Codex mode that matches the user\'s configuration', () => {
  it.each([
    [{ sandbox_mode: 'danger-full-access', approval_policy: 'never' }, 'agent-full-access'],
    [{ sandbox_mode: 'workspace-write', approval_policy: 'on-request' }, 'workspace-write'],
    [{ sandbox_mode: 'read-only' }, 'read-only'],
  ])('%o runs as %s', (config, mode) => {
    expect(modeFor(config)).toBe(mode)
  })

  // Full access never asks, so it is used only when the user turned asking off too.
  it.each([[{ sandbox_mode: 'danger-full-access', approval_policy: 'on-request' }], [{ sandbox_mode: 'danger-full-access' }], [{}], [null]])('leaves the tool default for %o', config => {
    expect(modeFor(config)).toBeNull()
  })
})
