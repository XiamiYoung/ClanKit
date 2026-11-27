// @vitest-environment node
import { it, expect, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { LocalIndex } = require('vectra')
const { ReplyBank } = require('../ReplyBank')
const localEmbedding = require('../../lib/localEmbedding')

it('returns only the requested number of closest replies from the Vectra index', async () => {
  const root = await mkdtemp(join(tmpdir(), 'clankit-reply-bank-'))
  const ready = vi.spyOn(localEmbedding, 'isModelReady').mockReturnValue({ ready: true })
  const embed = vi.spyOn(localEmbedding, 'embed').mockResolvedValue([1, 0])

  try {
    const bankDir = join(root, 'agent-1', 'replybank')
    await mkdir(bankDir, { recursive: true })
    await writeFile(join(bankDir, 'meta.json'), '{}')
    const index = new LocalIndex(join(bankDir, 'index'))
    await index.createIndex()
    await index.upsertItem({ id: 'distant', vector: [-1, 0], metadata: { replyText: 'Distant' } })
    await index.upsertItem({ id: 'closest', vector: [1, 0], metadata: { replyText: 'Closest' } })
    await index.upsertItem({ id: 'near', vector: [1, 1], metadata: { replyText: 'Near' } })
    await index.upsertItem({ id: 'unrelated', vector: [0, 1], metadata: { replyText: 'Unrelated' } })

    const bank = new ReplyBank(root)
    const defaultResults = await bank.retrieve('agent-1', 'Sample query')
    const limitedResults = await bank.retrieve('agent-1', 'Sample query', 1)
    expect(defaultResults.map(result => result.replyText)).toEqual(['Closest', 'Near', 'Unrelated'])
    expect(limitedResults.map(result => result.replyText)).toEqual(['Closest'])
  } finally {
    ready.mockRestore()
    embed.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
