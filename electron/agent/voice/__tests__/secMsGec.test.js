import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const { signSecMsGec } = createRequire(import.meta.url)('../secMsGec')

describe('Edge TTS Sec-MS-GEC v2 token', () => {
  // This implementation's output was accepted by the live service when it was ported.
  it('stays stable for a fixed input', () => {
    expect(signSecMsGec('1340000000000000006A5AA1D4EAFF4E9FB37E23D68491D6F4'))
      .toBe('0BA3746AC6CDE629-57AFCA24B569E73E5ACB7945F415DC12441D2E92946EED526B4ABB80843738EB')
  })
})
