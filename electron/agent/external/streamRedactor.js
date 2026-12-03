'use strict'

const SENSITIVE_NAME = /token|key|secret|passw|pwd|auth|cookie|credential|signature|session/i
// Shorter values are ordinary settings (flags, ports); hiding them would garble replies.
const MIN_SECRET = 4
// A long unbroken run of letters and digits is treated as a credential whatever its name.
const looksLikeToken = value => value.length >= 20 && /^[A-Za-z0-9_\-+=.]+$/.test(value) && /[A-Za-z]/.test(value) && /\d/.test(value)

function urlSecrets(text) {
  let url
  try { url = new URL(text) } catch { return [] }
  const found = [url.password]
  // Without a password the user part is usually the token itself.
  if (!url.password || looksLikeToken(url.username)) found.push(url.username)
  for (const [name, value] of url.searchParams) {
    if (SENSITIVE_NAME.test(name) || looksLikeToken(value)) found.push(value)
  }
  return found.flatMap(value => {
    if (!value) return []
    try { return [value, decodeURIComponent(value)] } catch { return [value] }
  })
}

function namedSecrets(name, value) {
  if (typeof value !== 'string') return []
  if (!SENSITIVE_NAME.test(name) && !looksLikeToken(value)) return urlSecrets(value)
  const scheme = /^(?:bearer|basic|token|apikey)\s+(\S+)$/i.exec(value)
  return [value, ...(scheme ? [scheme[1]] : []), ...urlSecrets(value)]
}

function argumentSecrets(args) {
  return (args || []).flatMap((arg, index) => {
    const inline = /^--?([\w-]+)=(.*)$/s.exec(arg)
    if (inline) return namedSecrets(inline[1], inline[2])
    if (arg.startsWith('-')) return []
    const flag = /^--?([\w-]+)$/.exec(args[index - 1] || '')
    return namedSecrets(flag ? flag[1] : '', arg)
  })
}

/** The values in these ACP server definitions that must never reach the chat. */
function secretValues(servers) {
  const values = (servers || []).flatMap(server => [
    ...[...(server.env || []), ...(server.headers || [])].flatMap(item => namedSecrets(item.name, item.value)),
    ...(server.url ? urlSecrets(server.url) : []),
    ...argumentSecrets(server.args),
  ])
  return [...new Set(values.filter(value => value.length >= MIN_SECRET))]
}

function createStreamRedactor(values) {
  const secrets = [...new Set((values || []).filter(value => typeof value === 'string' && value.length))].sort((a, b) => b.length - a.length)
  let pending = ''
  function drain(final) {
    let result = ''
    while (pending) {
      if (!final && secrets.some(secret => secret.length > pending.length && secret.startsWith(pending))) break
      const match = secrets.find(secret => pending.startsWith(secret))
      if (match) {
        result += '[redacted]'
        pending = pending.slice(match.length)
      } else {
        result += pending[0]
        pending = pending.slice(1)
      }
    }
    return result
  }
  return {
    write(text) { pending += text; return drain(false) },
    flush() { return drain(true) },
  }
}

module.exports = { createStreamRedactor, secretValues }
