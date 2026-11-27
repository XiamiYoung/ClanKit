import { describe, it, expect } from 'vitest'
import { platformsMissingAllowedUsers } from '../imAccess'

describe('platformsMissingAllowedUsers', () => {
  it('names every enabled platform without an allowed user', () => {
    expect(platformsMissingAllowedUsers({
      telegram: { enabled: true, allowedUsers: [] },
      whatsapp: { enabled: true },
      feishu: { enabled: true, allowedUsers: ['ou_1'] },
      teams: { enabled: true, selfOnly: false, allowedUsers: [] },
    })).toEqual(['Telegram', 'WhatsApp', 'Microsoft Teams'])
  })

  it('ignores disabled platforms and Teams limited to the owner’s own chat', () => {
    expect(platformsMissingAllowedUsers({
      telegram: { enabled: false, allowedUsers: [] },
      teams: { enabled: true, allowedUsers: [] },
    })).toEqual([])
  })
})
