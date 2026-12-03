// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const require = createRequire(import.meta.url)
const { materializeMedia } = require('../mediaFiles')

describe('generated media files', () => {
  it('retains local outputs and saves inline media for later playback', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clankit-media-'))
    try {
      const video = path.join(dir, 'a video.mp4')
      fs.writeFileSync(video, 'video')
      const files = materializeMedia([
        { path: video },
        { data: Buffer.from('image').toString('base64'), mimeType: 'image/png' },
        { path: 'https://example.com/a.png' },
      ], dir)
      expect(files).toHaveLength(2)
      expect(files[0]).toMatchObject({ path: video, name: 'a video.mp4', mimeType: 'video/mp4' })
      expect(files[0].url).toMatch(/^vault-asset:/)
      expect(files[0].url).toContain('a%20video.mp4')
      expect(fs.readFileSync(files[1].path, 'utf8')).toBe('image')
      expect(files[1].mimeType).toBe('image/png')
      expect(files[1]).not.toHaveProperty('data')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
