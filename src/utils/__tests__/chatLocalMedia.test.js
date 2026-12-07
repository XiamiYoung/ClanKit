import { describe, expect, it } from 'vitest'
import { extractLocalMedia } from '../chatLocalMedia'

describe('local media links', () => {
  it('turns a Windows WAV link into a playable local media reference', () => {
    const result = extractLocalMedia('Done: [Download WAV](D:\\agent_dir_test\\two_second_melody.wav)')
    expect(result.text).toBe('Done: Download WAV')
    expect(result.files).toEqual([{ path: 'D:\\agent_dir_test\\two_second_melody.wav', name: 'two_second_melody.wav', mimeType: 'audio/wav', url: 'vault-asset:///D:/agent_dir_test/two_second_melody.wav' }])
  })

  it('handles local file URLs and leaves remote and unsupported links alone', () => {
    const result = extractLocalMedia('[video](file:///C:/My%20Files/demo.mp4) [web](https://example.com/a.mp3) [doc](/tmp/a.pdf)')
    expect(result.files).toEqual([{ path: 'C:/My Files/demo.mp4', name: 'demo.mp4', mimeType: 'video/mp4', url: 'vault-asset:///C:/My%20Files/demo.mp4' }])
    expect(result.text).toContain('[web](https://example.com/a.mp3)')
    expect(result.text).toContain('[doc](/tmp/a.pdf)')
  })

  it('preserves WSL hosts and distro names for local media links', () => {
    const result = extractLocalMedia('[audio](file://wsl.localhost/Debian/home/user/test%20audio.wav)')
    expect(result.files).toEqual([{ path: '//wsl.localhost/Debian/home/user/test audio.wav', name: 'test audio.wav', mimeType: 'audio/wav', url: 'vault-asset://wsl.localhost/Debian/home/user/test%20audio.wav' }])
  })
})
