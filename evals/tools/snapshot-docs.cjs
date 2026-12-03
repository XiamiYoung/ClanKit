/**
 * Copy a list of private docs into a git-ignored folder with sensitive data redacted, as the source of an eval
 * knowledge base.
 *
 *   node evals/tools/snapshot-docs.cjs --from <docs root> --out <ignored folder> --files a.md,docs/b.md
 *
 * Exit code 1 when the safety net still finds something sensitive in what was written. The output folder must be
 * ignored by git (checked with `git check-ignore`), so private text cannot be committed by accident.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')
const { redact, findResidue } = require('./redact.cjs')

const FORBIDDEN = new Set(['agents.md']) // agent instruction files are not support knowledge

/** "docs/architecture/plans.md" -> "docs--architecture--plans.md": one flat file per doc in the knowledge base. */
function flatName(relative) {
  return relative.split(/[\\/]/).join('--')
}

function snapshotDocs({ from, out, files }) {
  if (!files.length) throw new Error('No files listed')
  const report = { files: {}, residue: [] }
  fs.mkdirSync(out, { recursive: true })
  for (const relative of files) {
    if (FORBIDDEN.has(path.basename(relative).toLowerCase())) throw new Error(`${relative} is not allowed in a snapshot`)
    const source = path.join(from, relative)
    if (!fs.existsSync(source)) throw new Error(`File not found: ${relative}`)
    const { text, counts } = redact(fs.readFileSync(source, 'utf8'))
    fs.writeFileSync(path.join(out, flatName(relative)), text)
    report.files[relative] = counts
    for (const item of findResidue(text)) report.residue.push({ file: relative, ...item })
  }
  return report
}

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`Bad argument near "${argv[i]}"`)
    args[argv[i].slice(2)] = argv[i + 1]
  }
  for (const key of ['from', 'out', 'files']) if (!args[key]) throw new Error('Usage: snapshot-docs.cjs --from DIR --out DIR --files a.md,b.md')
  return { from: path.resolve(args.from), out: path.resolve(args.out), files: args.files.split(',').map(name => name.trim()).filter(Boolean) }
}

function assertIgnoredByGit(directory) {
  fs.mkdirSync(directory, { recursive: true })
  try {
    execFileSync('git', ['check-ignore', '-q', directory], { stdio: 'ignore' })
  } catch {
    throw new Error(`Refusing to write private docs to ${directory}: it is not ignored by git. Add it to .gitignore first.`)
  }
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2))
    assertIgnoredByGit(options.out)
    const report = snapshotDocs(options)
    for (const [file, counts] of Object.entries(report.files)) console.log(`${file}: ${JSON.stringify(counts)}`)
    if (report.residue.length) {
      console.error('RESIDUE FOUND (not safe to use):')
      for (const item of report.residue) console.error(`  ${item.file}: ${item.name} (${item.sample})`)
      process.exit(1)
    }
    console.log('Snapshot written, no residue found.')
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}

module.exports = { snapshotDocs, flatName }
