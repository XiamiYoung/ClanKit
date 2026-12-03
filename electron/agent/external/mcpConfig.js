'use strict'

function pairs(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.entries(value).filter(([, item]) => item != null).map(([name, item]) => ({ name, value: String(item) }))
}

function toAcpServers(servers) {
  const names = new Set()
  return (servers || []).filter(server => server?.enabled !== false).map(server => {
    if (typeof server.id !== 'string' || !server.id.trim()) throw new Error('MCP server has no identifier')
    const name = `clankit_${server.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
    if (names.has(name)) throw new Error('MCP server identifiers collide')
    names.add(name)
    if (server.url) {
      let url
      try { url = new URL(server.url) } catch { throw new Error('MCP server URL is invalid') }
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('MCP server URL is invalid')
      return { type: server.transport === 'sse' ? 'sse' : 'http', name, url: server.url, headers: pairs(server.headers) }
    }
    if (typeof server.command !== 'string' || !server.command.trim()) throw new Error('MCP server has no command')
    return { name, command: server.command, args: Array.isArray(server.args) ? server.args.map(String) : [], env: pairs(server.env) }
  })
}

module.exports = { toAcpServers }
