// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { needsNativeResume, trackNativeSessions, deleteNativeSessions } = require('../driver/nativeSessions.cjs')
const dataset = require('../suites/golden/external/dataset.json')

describe('native sessions in evaluations', () => {
  it('keeps resumable sessions only for items that compact or continue after a stop', () => {
    const items = dataset.items || dataset
    const ids = items.filter(item => needsNativeResume(item.input.scenario)).map(item => item.id).sort()
    expect(ids).toEqual(['X32', 'X33', 'X42', 'X43', 'X44', 'X45'])
  })

  it('records persisted sessions and ignores ephemeral ones', async () => {
    const deps = { createRunner: options => ({ open: async () => ({ sessionId: options.id }) }) }
    const original = deps.createRunner
    const tracked = trackNativeSessions(deps)
    const options = { backend: 'codex', cwd: 'work', sessionPersistence: 'persistent', id: 'kept' }
    await deps.createRunner(options).open()
    await deps.createRunner(options).open()
    await deps.createRunner({ ...options, sessionPersistence: 'ephemeral', id: 'gone' }).open()
    expect(tracked.sessions()).toEqual([{ backend: 'codex', sessionId: 'kept', cwd: 'work' }])
    tracked.restore()
    expect(deps.createRunner).toBe(original)
  })

  it('deletes every session and reports the ones that could not be removed', async () => {
    const remove = vi.fn().mockResolvedValueOnce().mockRejectedValueOnce(new Error('locked'))
    const result = await deleteNativeSessions([{ backend: 'codex', sessionId: 'a' }, { backend: 'claude-code', sessionId: 'b' }], {}, remove)
    expect(result).toEqual({ deleted: 1, failed: [{ backend: 'claude-code', sessionId: 'b', error: 'locked' }] })
  })
})
