import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { grantForSendMessage } = require('../entryPolicy')

describe('subscription entry policy', () => {
  it('allows only an explicit single-chat request', () => {
    expect(grantForSendMessage({ isGroup: false })).toBe('interactive-chat')
    for (const isGroup of [true, undefined, null, 0, 'false']) {
      expect(grantForSendMessage({ isGroup })).toBeNull()
    }
    expect(grantForSendMessage()).toBeNull()
  })
})
