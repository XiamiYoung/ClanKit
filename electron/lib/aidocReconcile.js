'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { scanKnowledgeFiles } = require('./aidocIndex')
const { createLinkResolver } = require('./aidocLinkResolver')
const { extractWikiLinks } = require('./aidocLinkParser')
const { wikiLanguageOf } = require('./aidocLanguages')
const { parseFrontmatter, sha256Text } = require('./aidocFrontmatter')
const { updateRegistry } = require('./aidocRegistry')

const fileKey = rel => process.platform === 'win32' ? rel.toLowerCase() : rel
const sourcePaths = value => Array.isArray(value) ? value.filter(rel => typeof rel === 'string') : []

function vaultIdentity(root) {
  const stat = fs.statSync(root)
  if (!stat.isDirectory()) throw new Error(`Knowledge base root is not a directory: ${root}`)
  fs.accessSync(root, fs.constants.R_OK | fs.constants.X_OK)
  return `${stat.dev}:${stat.ino}`
}

function vaultFile(root, rel, area) {
  const segments = rel.split('/')
  if (segments[0] !== area || segments.length < 2 || segments.some(seg => !seg || /^[.]{1,2}$|[. ]$|[:\\\0]/.test(seg))) {
    throw new Error(`Invalid vault path: ${rel}`)
  }
  let abs = root
  for (const [index, segment] of segments.entries()) {
    abs = path.join(abs, segment)
    try {
      const stat = fs.lstatSync(abs)
      if (index === segments.length - 1 ? !stat.isFile() : !stat.isDirectory()) {
        throw new Error(`Unexpected file type at ${abs}`)
      }
    } catch (error) {
      if (error.code === 'ENOENT') return null
      throw error
    }
  }
  return abs
}

function replaceFile(abs, content) {
  const temp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', flag: 'wx' })
    fs.renameSync(temp, abs)
  } finally {
    fs.rmSync(temp, { force: true })
  }
}

// Change only the sources field, preserving other metadata, the body, and original line endings.
function replaceSourceMetadata(content, sources) {
  const frontmatter = /^(\uFEFF?---[^\S\r\n]*\r?\n)([\s\S]*?)(^---[^\S\r\n]*(?:\r?\n|$))/m.exec(content)
  if (!frontmatter || frontmatter.index !== 0) return null
  const [, opening, header, closing] = frontmatter
  const keys = header.match(/^sources[ \t]*:/gm)
  if (keys?.length !== 1) return null
  const eol = opening.endsWith('\r\n') ? '\r\n' : '\n'
  const values = sources.map(source => {
    if (/[\r\n]/.test(source)) return null
    if (!source.includes("'")) return `'${source}'`
    if (!/["\\]/.test(source)) return `"${source}"`
    return null
  })
  if (values.includes(null)) return null
  const withSources = header.replace(/^sources[ \t]*:[^\r\n]*\r?\n(?:[ \t]*-[ \t]+[^\r\n]*\r?\n)*/m,
    () => `sources:${eol}${values.map(value => `  - ${value}${eol}`).join('')}`)
  return opening + withSources + closing + content.slice(frontmatter[0].length)
}

function removeIndexEntries(content, indexRel, resolve, deleted) {
  let fence = ''
  return content.split(/(?<=\n)/).map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = ''
      return line
    }
    if (marker) { fence = marker; return line }
    if (!/^[ \t]*[-*+] +\[\[/.test(line)) return line
    const links = extractWikiLinks(line)
    if (links.length !== 1) return line
    const target = resolve(indexRel, links[0])
    return target.kind === 'resolved' && deleted.has(fileKey(target.rel)) ? '' : line
  }).join('')
}

// Rewrite only explicit wiki/Markdown link destinations, leaving code and prose alone.
function rewriteSourceLinks(content, mapping) {
  let fence = ''
  return content.split(/(?<=\n)/).map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker?.[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = ''
      return line
    }
    if (marker) { fence = marker; return line }
    return line.split(/(`+[^`]*`+)/g).map((part, i) => {
      if (i % 2) return part
      return part.replace(/\[\[([^\]\r\n]+)\]\]|(\]\()([^\s)]+)(\))/g, (whole, wiki, prefix, dest, suffix) => {
        if (wiki !== undefined) {
          const match = /^([^|#]+)([|#].*)?$/.exec(wiki)
          const target = match?.[1]
          const next = mapping.get(fileKey(target || ''))
          return next ? `[[${next}${match[2] || ''}]]` : whole
        }
        let decoded
        try { decoded = decodeURIComponent(dest) } catch { return whole }
        const next = mapping.get(fileKey(decoded))
        if (!next) return whole
        return `${prefix}${dest === decoded ? next : next.split('/').map(encodeURIComponent).join('/')}${suffix}`
      })
    }).join('')
  }).join('')
}

async function repairSourceMoves({ root, registryFile, removed, shouldStop = () => false }) {
  const result = { removed: [], movedTargets: [], deferred: [], updatedPages: [], warnings: [] }
  const rollback = []
  try {
    await updateRegistry(registryFile, async registry => {
      const identity = vaultIdentity(root)
      const files = await scanKnowledgeFiles(root, { folders: ['kb_source'] })
      if (shouldStop() || vaultIdentity(root) !== identity) return registry
      const present = new Map(files.map(file => [fileKey(file.rel), file]))
      const missing = removed.filter(rel => registry.sources[rel] && !present.has(fileKey(rel)) && !vaultFile(root, rel, 'kb_source'))
      const hashes = new Map()
      for (const file of missing.length ? files : []) {
        if (shouldStop()) return registry
        const hash = createHash('sha256').update(fs.readFileSync(file.abs)).digest('hex')
        if (!hashes.has(hash)) hashes.set(hash, [])
        hashes.get(hash).push(file)
      }
      const moves = new Map()
      for (const rel of missing) {
        const record = registry.sources[rel]
        const candidates = hashes.get(record.hash) || []
        if (!candidates.length) continue
        if (candidates.length !== 1 || missing.filter(old => registry.sources[old].hash === record.hash).length !== 1 || registry.sources[candidates[0].rel]) {
          result.deferred.push(rel)
          result.warnings.push({ rel, step: 'reconcile', detail: 'Ambiguous source move; cleanup deferred' })
          continue
        }
        const target = candidates[0]
        moves.set(rel, target)
      }
      const sources = { ...registry.sources }
      const pages = { ...registry.pages }
      for (const [old, target] of moves) {
        const record = sources[old]
        sources[target.rel] = { ...record, mtimeMs: target.mtimeMs, size: target.size }
        delete sources[old]
        result.removed.push(old)
        result.movedTargets.push(target.rel)
      }
      const byName = new Map()
      for (const file of files) {
        const name = fileKey(path.posix.basename(file.rel))
        if (!byName.has(name)) byName.set(name, [])
        byName.get(name).push(file.rel)
      }
      for (const [rel, record] of Object.entries(pages)) {
        if (shouldStop()) throw new Error('Reconciliation stopped')
        if (!wikiLanguageOf(rel) || path.posix.extname(rel).toLowerCase() !== '.md') continue
        let abs
        try { abs = vaultFile(root, rel, 'wiki') } catch (error) {
          result.warnings.push({ rel, step: 'reconcile', detail: error.message }); continue
        }
        if (!abs) continue
        const before = fs.readFileSync(abs, 'utf8')
        const { data, hasFrontmatter } = parseFrontmatter(before)
        const owned = new Set(sourcePaths(record.sources).map(fileKey))
        const mapping = new Map([...moves].map(([old, target]) => [fileKey(old), target.rel]))
        // Older cleanup may have removed the former registry entry. Only infer a match
        // when this managed page names the current source and its filename is unique.
        const links = [...extractWikiLinks(before)]
        for (const match of before.matchAll(/\]\(([^\s)]+)\)/g)) {
          try { links.push(decodeURIComponent(match[1])) } catch {}
        }
        const mentioned = new Set([...links, ...sourcePaths(record.sources), ...sourcePaths(data.sources)].map(fileKey))
        for (const old of mapping.keys()) if (!mentioned.has(old)) mapping.delete(old)
        const staleByName = new Map()
        for (const link of links) {
          if (!link.startsWith('kb_source/') || present.has(fileKey(link))) continue
          const name = fileKey(path.posix.basename(link))
          if (!staleByName.has(name)) staleByName.set(name, new Set())
          staleByName.get(name).add(fileKey(link))
        }
        for (const link of links) {
          if (!link.startsWith('kb_source/') || present.has(fileKey(link))) continue
          const candidates = byName.get(fileKey(path.posix.basename(link))) || []
          if (candidates.length === 1 && staleByName.get(fileKey(path.posix.basename(link)))?.size === 1 && owned.has(fileKey(candidates[0]))) mapping.set(fileKey(link), candidates[0])
        }
        if (!mapping.size) continue
        if (record.handEdited || sha256Text(before) !== record.hash || !hasFrontmatter || !Array.isArray(data.sources)) {
          result.warnings.push({ rel, step: 'reconcile', detail: 'Skipped edited or unmanaged page' }); continue
        }
        const nextSources = sourcePaths(data.sources).map(source => mapping.get(fileKey(source)) || source)
        let next = nextSources.some((source, i) => source !== data.sources[i]) ? replaceSourceMetadata(before, [...new Set(nextSources)]) : before
        if (next === null) { result.warnings.push({ rel, step: 'reconcile', detail: 'Could not safely update source metadata' }); continue }
        next = rewriteSourceLinks(next, mapping)
        if (next !== before) {
          replaceFile(abs, next)
          rollback.push(() => { if (fs.readFileSync(abs, 'utf8') === next) replaceFile(abs, before) })
          result.updatedPages.push(rel)
        }
        pages[rel] = { ...record, sources: [...new Set(sourcePaths(record.sources).map(source => mapping.get(fileKey(source)) || source))], hash: sha256Text(next) }
      }
      if (!moves.size && !result.updatedPages.length) return registry
      return { ...registry, sources, pages }
    })
  } catch (error) {
    for (const restore of rollback.reverse()) { try { restore() } catch {} }
    if (shouldStop()) return { removed: [], movedTargets: [], deferred: [], updatedPages: [], warnings: [] }
    throw error
  }
  return result
}

async function reconcileRemovedSources({ root, registryFile, removed, shouldStop = () => false }) {
  const result = { removed: [], deletedPages: [], updatedPages: [], warnings: [] }
  if (!removed.length || shouldStop()) return result
  const rollback = []
  try {
    await updateRegistry(registryFile, async registry => {
      const identity = vaultIdentity(root)
      const wiki = await scanKnowledgeFiles(root, { folders: ['wiki'] })
      if (shouldStop()) return registry
      if (vaultIdentity(root) !== identity) throw new Error(`Knowledge base root changed during reconciliation: ${root}`)
      const absent = new Set()
      for (const rel of removed) {
        if (!Object.hasOwn(registry.sources, rel)) continue
        try {
          if (!vaultFile(root, rel, 'kb_source')) absent.add(fileKey(rel))
        } catch (error) {
          result.warnings.push({ rel, step: 'reconcile', detail: error.message })
        }
      }
      if (!absent.size) return registry

      const sources = { ...registry.sources }
      const pages = { ...registry.pages }
      const owners = new Map()
      for (const [rel, record] of Object.entries(sources)) {
        for (const page of sourcePaths(record.pages)) {
          const key = fileKey(page)
          if (!owners.has(key)) owners.set(key, [])
          owners.get(key).push(rel)
        }
        if (absent.has(fileKey(rel))) {
          delete sources[rel]
          result.removed.push(rel)
        }
      }

      const deleted = new Set()
      const affectedIndexes = new Set()
      for (const [rel, record] of Object.entries(pages)) {
        const lang = wikiLanguageOf(rel)
        if (!lang || path.posix.extname(rel).toLowerCase() !== '.md' || /^(index|schema|log)\.md$/i.test(path.posix.basename(rel))) continue
        const references = new Set([...sourcePaths(record.sources), ...(owners.get(fileKey(rel)) || [])])
        if (![...references].some(source => absent.has(fileKey(source)))) continue
        let abs
        try {
          abs = vaultFile(root, rel, 'wiki')
        } catch (error) {
          pages[rel] = { ...record, sources: [...references].filter(source => !absent.has(fileKey(source))), handEdited: true }
          result.warnings.push({ rel, step: 'reconcile', detail: error.message })
          continue
        }
        if (!abs) {
          delete pages[rel]
          deleted.add(fileKey(rel))
          affectedIndexes.add(`wiki/${lang}/index.md`)
          continue
        }
        const before = fs.readFileSync(abs, 'utf8')
        const { data, hasFrontmatter } = parseFrontmatter(before)
        for (const source of sourcePaths(data.sources)) references.add(source)
        const remaining = [...references].filter(source => !absent.has(fileKey(source)))
        const managed = !record.handEdited && sha256Text(before) === record.hash && hasFrontmatter && Array.isArray(data.sources)
        if (!managed) {
          pages[rel] = { ...record, sources: remaining, handEdited: true }
        } else if (!remaining.length) {
          fs.unlinkSync(abs)
          rollback.push(() => fs.writeFileSync(abs, before, { encoding: 'utf8', flag: 'wx' }))
          delete pages[rel]
          deleted.add(fileKey(rel))
          affectedIndexes.add(`wiki/${lang}/index.md`)
          result.deletedPages.push(rel)
        } else {
          const matches = remaining.length === data.sources.length && remaining.every((source, index) => source === data.sources[index])
          const next = matches ? before : replaceSourceMetadata(before, remaining)
          if (next === null) result.warnings.push({ rel, step: 'reconcile', detail: 'Could not safely update source metadata' })
          if (next !== null && next !== before) {
            replaceFile(abs, next)
            rollback.push(() => { if (fs.readFileSync(abs, 'utf8') === next) replaceFile(abs, before) })
            result.updatedPages.push(rel)
          }
          pages[rel] = { ...record, sources: remaining, hash: sha256Text(next ?? before) }
        }
      }

      if (deleted.size) {
        for (const [rel, record] of Object.entries(sources)) {
          if (!sourcePaths(record.pages).some(page => deleted.has(fileKey(page)))) continue
          const prune = items => sourcePaths(items).filter(page => !deleted.has(fileKey(page)))
          sources[rel] = { ...record, pages: prune(record.pages), langs: Object.fromEntries(Object.entries(record.langs)
            .map(([lang, language]) => [lang, { ...language, pages: prune(language.pages) }])) }
        }
        const resolve = createLinkResolver([...wiki.map(file => file.rel), ...result.deletedPages])
        for (const rel of affectedIndexes) {
          const abs = vaultFile(root, rel, 'wiki')
          if (!abs) continue
          const before = fs.readFileSync(abs, 'utf8')
          const next = removeIndexEntries(before, rel, resolve, deleted)
          if (next === before) continue
          replaceFile(abs, next)
          rollback.push(() => { if (fs.readFileSync(abs, 'utf8') === next) replaceFile(abs, before) })
        }
      }
      return { ...registry, sources, pages }
    })
  } catch (error) {
    for (const restore of rollback.reverse()) {
      try { restore() } catch { /* Concurrent user changes take precedence. */ }
    }
    throw error
  }
  return result
}

module.exports = { reconcileRemovedSources, repairSourceMoves }
