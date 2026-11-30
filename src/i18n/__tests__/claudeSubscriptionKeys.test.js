import { describe, it, expect } from 'vitest'
import { createRequire } from 'node:module'
import { en, zh } from '../index'

const require = createRequire(import.meta.url)
const { ERROR_CODES } = require('../../../electron/agent/claudeSubscription/constants')

const flatten = (entry, prefix = '') => Object.entries(entry).flatMap(([key, value]) =>
  typeof value === 'string' ? [[prefix + key, value]] : flatten(value, `${prefix}${key}.`))

describe('Claude subscription copy', () => {
  it('has the same keys in both languages', () => {
    const keys = language => flatten(language.claudeSubscription).map(([key]) => key).sort()
    expect(keys(zh)).toEqual(keys(en))
  })

  it('is readable Chinese', () => {
    const broken = flatten(zh.claudeSubscription).filter(([, value]) => !/[一-鿿]/.test(value) || /\?{2}/.test(value))
    expect(broken).toEqual([])
  })

  it('explains every error code', () => {
    for (const code of Object.values(ERROR_CODES)) {
      expect(en.claudeSubscription.errors[code], code).toBeTruthy()
      expect(zh.claudeSubscription.errors[code], code).toBeTruthy()
    }
  })

  it('names the provider without the program name', () => {
    expect(en.claudeSubscription.name).toBe('Claude subscription')
    expect(zh.claudeSubscription.name).toBe('Claude 订阅')
  })
})
