// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { handOver } = require('../agent')

describe('hand-over note', () => {
  it('says revised work goes back with an @mention and is not a final answer', () => {
    const note = handOver([{ role: 'assistant', content: 'Please add the footer. @Writer' }], 'Writer', '@Reviewer')
    expect(note).toMatch(/asks you to fix or revise your work.*end your reply with @Reviewer.*not a final answer/is)
  })
})
