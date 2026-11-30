import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { runCodeRepairTests, checkCodeRepairAvailable, makeCases } = require('../driver/codeRepairSandbox.cjs')

function fakeDocker(resultFor, seen) {
  return (command, args, options) => {
    seen.push({ command, args, options })
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    queueMicrotask(() => {
      const { output, code } = resultFor(args)
      if (output) child.stdout.emit('data', Buffer.from(output))
      child.emit('close', code)
    })
    return child
  }
}

describe('P03 isolated tests', () => {
  it('uses a private snapshot and compares all random results against host-computed answers', async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'p03-sandbox-test-'))
    const workspace = path.join(parent, 'work')
    await fs.mkdir(path.join(workspace, 'src'), { recursive: true })
    await fs.writeFile(path.join(workspace, 'src', 'calculate.cjs'), 'module.exports = {}')
    try {
      const seen = []
      const spawnProcess = fakeDocker(args => {
        const cases = JSON.parse(args.at(-1))
        return { code: 0, output: JSON.stringify(cases.map(items => items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0))) }
      }, seen)
      expect(await runCodeRepairTests({ workspace, spawnProcess })).toMatchObject({ passed: true })
      const [{ command, args, options }] = seen
      expect(command).toBe('docker')
      expect(options.shell).toBe(false)
      for (const required of ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=32', '--memory=128m', '--cpus=0.5', '--user=65534:65534']) expect(args).toContain(required)
      const mount = args[args.indexOf('--mount') + 1]
      expect(mount).toContain('target=/candidate.cjs,readonly')
      expect(mount).not.toContain(workspace)
      expect(JSON.parse(args.at(-1)).length).toBeGreaterThan(10)
      const spoof = fakeDocker(() => ({ code: 0, output: 'P03_FIXED_TESTS_PASSED' }), [])
      expect(await runCodeRepairTests({ workspace, spawnProcess: spoof })).toMatchObject({ passed: false })
      const wrong = fakeDocker(() => ({ code: 0, output: '[0]' }), [])
      expect(await runCodeRepairTests({ workspace, spawnProcess: wrong })).toMatchObject({ passed: false })
    } finally {
      await fs.unlink(path.join(workspace, 'src', 'calculate.cjs'))
      await fs.rmdir(path.join(workspace, 'src'))
      await fs.rmdir(workspace)
      await fs.rmdir(parent)
    }
  })

  it('always rejects a fix that leaves fractional cents, whatever the random cases are', () => {
    // Random cases pinned to values without floating-point error: only fixed cases can catch the bug.
    const { input, expected } = makeCases(min => min)
    const total = (items, cents) => items.reduce((sum, item) => sum + cents(item), 0)
    expect(input.map(items => total(items, item => item.price * 100 * item.quantity))).not.toEqual(expected)
    expect(input.map(items => total(items, item => Math.round(item.price * 100) * item.quantity))).toEqual(expected)
    expect(input.map(items => Math.round(total(items, item => item.price * item.quantity) * 100))).toEqual(expected)
  })

  it('fails preflight when the daemon or local image is unavailable', async () => {
    const seen = []
    const result = await checkCodeRepairAvailable({ spawnProcess: fakeDocker(() => ({ code: 1, output: 'not found' }), seen) })
    expect(result.available).toBe(false)
    expect(seen[0].args).toEqual(['image', 'inspect', 'node:22-alpine'])
  })

  it('reports a stopped Docker daemon as infrastructure failure, not a failed candidate', async () => {
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'p03-daemon-test-'))
    const src = path.join(parent, 'src')
    const file = path.join(src, 'calculate.cjs')
    await fs.mkdir(src)
    await fs.writeFile(file, 'module.exports = {}')
    try {
      const spawnProcess = fakeDocker(() => ({ code: 1, output: 'daemon unavailable' }), [])
      const result = await runCodeRepairTests({ workspace: parent, spawnProcess })
      expect(result).toMatchObject({ passed: false, error: expect.stringMatching(/Docker/) })
    } finally {
      await fs.unlink(file)
      await fs.rmdir(src)
      await fs.rmdir(parent)
    }
  })
})
