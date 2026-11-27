// @vitest-environment node
import { describe, it, expect } from 'vitest'

const { shouldHandleMessage } = require('../adapters/whatsapp')

const me = { id: '6511111111:7@s.whatsapp.net', lid: '99001122:7@lid' }
const own = { remoteJid: '6511111111@s.whatsapp.net', fromMe: true }
const toFriend = { remoteJid: '6522222222@s.whatsapp.net', fromMe: true }
const fromFriend = { remoteJid: '6522222222@s.whatsapp.net', fromMe: false }

describe('self chat only', () => {
  const opts = { selfOnly: true, allowedUsers: ['6522222222'] }

  it('handles what the owner writes to themselves, under either address', () => {
    expect(shouldHandleMessage(own, me, opts)).toBe(true)
    expect(shouldHandleMessage({ remoteJid: '99001122@lid', fromMe: true }, me, opts)).toBe(true)
  })

  it('ignores the owner’s messages to others and anything from others', () => {
    expect(shouldHandleMessage(toFriend, me, opts)).toBe(false)
    expect(shouldHandleMessage(fromFriend, me, opts)).toBe(false)
  })

  it('is the default, and needs no list', () => {
    expect(shouldHandleMessage(own, me, {})).toBe(true)
    expect(shouldHandleMessage(fromFriend, me, { allowedUsers: ['6522222222'] })).toBe(false)
  })

  it('handles nothing before the own account is known', () => {
    expect(shouldHandleMessage(own, undefined, opts)).toBe(false)
  })
})

describe('with allowed users', () => {
  const opts = { selfOnly: false, allowedUsers: ['6522222222'] }

  it('handles the self chat and messages from listed numbers', () => {
    expect(shouldHandleMessage(own, me, opts)).toBe(true)
    expect(shouldHandleMessage(fromFriend, me, opts)).toBe(true)
  })

  it('finds the number of a sender addressed by an internal id', () => {
    expect(shouldHandleMessage({ remoteJid: '5555@lid', remoteJidAlt: '6522222222@s.whatsapp.net', fromMe: false }, me, opts)).toBe(true)
  })

  it('never answers into a chat because the owner wrote there', () => {
    expect(shouldHandleMessage(toFriend, me, opts)).toBe(false)
  })

  it('ignores unlisted senders, an empty list and group chats', () => {
    expect(shouldHandleMessage({ remoteJid: '6533333333@s.whatsapp.net' }, me, opts)).toBe(false)
    expect(shouldHandleMessage(fromFriend, me, { selfOnly: false, allowedUsers: [] })).toBe(false)
    expect(shouldHandleMessage({ remoteJid: '123@g.us', participant: '6522222222@s.whatsapp.net' }, me, opts)).toBe(false)
  })
})
