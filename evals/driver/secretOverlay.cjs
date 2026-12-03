/**
 * Lets the production code read credentials from the isolated config.json without ever writing them
 * to disk: reads are merged with the in-memory secrets, writes are stripped.
 */
function stripSecrets(config) {
  if (!config || typeof config !== 'object') return config
  const without = (object, key) => {
    const copy = { ...object }
    delete copy[key]
    return copy
  }
  const out = { ...config }
  if (Array.isArray(out.providers)) out.providers = out.providers.map(provider => without(provider, 'apiKey'))
  if (out.smtp) out.smtp = without(out.smtp, 'pass')
  if (out.langfuse) out.langfuse = without(out.langfuse, 'secretKey')
  return out
}

/** Patch the dataStore singleton for the active config file only. Returns restore(). */
function overlayConfigSecrets(ds, { providers = [], langfuse } = {}) {
  const originals = {}
  for (const name of ['readJSON', 'readJSONAsync', 'writeJSON', 'writeJSONAtomic']) originals[name] = ds[name]
  const isConfig = file => file === ds.paths().CONFIG_FILE
  const keys = new Map(providers.map(provider => [provider.id || provider.type, provider.apiKey]))

  const merge = config => {
    if (!config || typeof config !== 'object') return config
    const out = { ...config }
    if (Array.isArray(out.providers)) {
      out.providers = out.providers.map(provider => {
        const apiKey = keys.get(provider.id || provider.type)
        return apiKey ? { ...provider, apiKey } : provider
      })
    }
    if (out.langfuse && langfuse?.secretKey) out.langfuse = { ...out.langfuse, secretKey: langfuse.secretKey }
    return out
  }

  ds.readJSON = (file, fallback) => isConfig(file) ? merge(originals.readJSON(file, fallback)) : originals.readJSON(file, fallback)
  ds.readJSONAsync = async (file, fallback) => {
    const data = await originals.readJSONAsync(file, fallback)
    return isConfig(file) ? merge(data) : data
  }
  ds.writeJSON = (file, data) => originals.writeJSON(file, isConfig(file) ? stripSecrets(data) : data)
  ds.writeJSONAtomic = (file, data) => originals.writeJSONAtomic(file, isConfig(file) ? stripSecrets(data) : data)

  return () => Object.assign(ds, originals)
}

module.exports = { overlayConfigSecrets, stripSecrets }
