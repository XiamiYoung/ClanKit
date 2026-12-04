// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const terminals = require('../terminalSessions')

afterEach(() => { terminals.released('session'); vi.useRealTimers() })

describe('supervised terminal sessions', () => {
  it('allows a bounded release wait only after every terminal has closed', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-04T00:00:00Z'))
    const first = terminals.opened('session')
    const second = terminals.opened('session')
    terminals.closed('session', first)
    expect(terminals.retryDeadline('session')).toBe(0)
    terminals.closed('session', second)
    expect(terminals.retryDeadline('session')).toBe(Date.now() + 120000)
    vi.advanceTimersByTime(120000)
    expect(terminals.retryDeadline('session')).toBe(0)
  })
})
