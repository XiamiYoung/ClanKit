const TYPES = {
  wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
}

// Only explicit Markdown links to absolute local audio/video files become players.
export function extractLocalMedia(text) {
  const files = []
  const seen = new Set()
  const cleaned = String(text || '').replace(/(?<!!)\[([^\]\n]+)\]\((<[^>\n]+>|[^)\n]+)\)/g, (match, label, destination) => {
    let path = destination.startsWith('<') ? destination.slice(1, -1) : destination
    if (/^file:\/\//i.test(path)) {
      try {
        const url = new URL(path)
        if (url.hostname && url.hostname !== 'localhost') return match
        path = decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:\/)/, '')
      } catch { return match }
    }
    if (!/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path)) return match
    const extension = path.match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase()
    const mimeType = TYPES[extension]
    if (!mimeType) return match
    const normalized = path.replace(/\\/g, '/')
    const key = normalized.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      const encoded = normalized.split('/').map((part, index) => index === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)).join('/')
      files.push({ path, name: normalized.split('/').pop(), mimeType, url: `vault-asset://${normalized.startsWith('/') ? '' : '/'}${encoded}` })
    }
    return label
  })
  return { text: cleaned, files }
}
