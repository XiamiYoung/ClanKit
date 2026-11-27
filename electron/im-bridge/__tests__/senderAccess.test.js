// @vitest-environment node
import { describe, it, expect } from 'vitest'

const { isSenderAllowed } = require('../senderAccess')

describe('isSenderAllowed', () => {
  it('lets nobody in when the list is empty or missing', () => {
    for (const list of [[], undefined, null, 'alice']) expect(isSenderAllowed(list, 'alice')).toBe(false)
  })

  it('lets in a sender matching by any of its identifiers', () => {
    expect(isSenderAllowed(['12345'], 'alice', '12345')).toBe(true)
    expect(isSenderAllowed(['alice'], 'alice', '12345')).toBe(true)
    expect(isSenderAllowed(['bob'], 'alice', '12345')).toBe(false)
  })

  it('never matches a missing identifier', () => {
    expect(isSenderAllowed([''], '', undefined)).toBe(false)
  })
})
