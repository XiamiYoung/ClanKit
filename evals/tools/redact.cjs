/**
 * Redaction for private documents that are about to become an eval knowledge base. Everything in the knowledge base
 * is sent to a model provider (as retrieved context, and to the LLM judges), so account ids, keys, emails and the like
 * must never get that far. The rules are generic; they know nothing about any particular project.
 *
 * redact(text)      -> { text, counts }   replaces every match with a placeholder, counts per rule
 * findResidue(text) -> [{ name, sample }] independent safety net: anything that still looks sensitive
 */

// Order matters: specific shapes (ARN, ssh url, keys) run before generic ones (account id, email).
const RULES = [
  { name: 'privateKey', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, placeholder: '<PRIVATE_KEY>' },
  { name: 'arn', pattern: /arn:aws[\w-]*:[^\s'"`),\]]+/g, placeholder: '<ARN>' },
  { name: 'accessKey', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, placeholder: '<AWS_ACCESS_KEY_ID>' },
  { name: 'sshUrl', pattern: /git@[A-Za-z0-9.-]+:[^\s'"`)]+/g, placeholder: '<GIT_SSH_URL>' },
  { name: 'githubUser', pattern: /(github\.com[/:])[A-Za-z0-9-]+/g, placeholder: '$1<GITHUB_USER>' },
  { name: 'email', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, placeholder: '<EMAIL>' },
  { name: 'awsProfile', pattern: /(--profile[ =])[^\s'"`]+/g, placeholder: '$1<AWS_PROFILE>' },
  { name: 'awsProfileYaml', pattern: /(\bprofile:[ \t]+)(?!<)[^\s'"`]+/g, placeholder: '$1<AWS_PROFILE>' },
  { name: 'awsProfileEnv',pattern: /(AWS_PROFILE=)[^\s'"`]+/g, placeholder: '$1<AWS_PROFILE>' },
  { name: 'accountId', pattern: /\b\d{12}\b/g, placeholder: '<ACCOUNT_ID>' },
  { name: 'cognitoClient', pattern: /(client[\s_-]*id\W{0,6})[0-9a-z]{20,32}\b/gi, placeholder: '$1<CLIENT_ID>' },
  { name: 'ipv4', pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, placeholder: '<IP>' },
  { name: 'homePath', pattern: /(\/home\/)[A-Za-z0-9._-]+/g, placeholder: '$1<USER>' },
  { name: 'windowsHome', pattern: /(C:\\Users\\)[^\\\s'"`]+/gi, placeholder: '$1<USER>' },
  { name: 'secretAssign', pattern: /\b((?:secret|password|passwd|token|api[_-]?key)\w*\s*[:=]\s*)(?!<)[^\s'"`,;]{8,}/gi, placeholder: '$1<REDACTED>' },
]

function redact(input) {
  let text = String(input)
  const counts = {}
  for (const rule of RULES) {
    text = text.replace(rule.pattern, (...args) => {
      counts[rule.name] = (counts[rule.name] || 0) + 1
      // Expand $1 in the placeholder from the capture groups of this match.
      return rule.placeholder.replace(/\$1/g, typeof args[1] === 'string' && args.length > 3 ? args[1] : '')
    })
  }
  return { text, counts }
}

// The safety net uses its own, deliberately broad shapes, so a gap in RULES shows up here instead of in a provider log.
const SUSPECTS = [
  { name: 'privateKey', pattern: /BEGIN [A-Z ]*PRIVATE KEY/ },
  { name: 'arn', pattern: /arn:aws/ },
  { name: 'accessKey', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{12,}/ },
  { name: 'email', pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/ },
  { name: 'accountId', pattern: /\b\d{12}\b/ },
  { name: 'ipv4', pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/ },
  { name: 'sshKey', pattern: /ssh-(?:rsa|ed25519) [A-Za-z0-9+/=]{20,}/ },
  // An unbroken blob (no / - _ separators, so paths and identifiers do not match) that mixes letters and digits.
  { name: 'longToken', pattern: /[A-Za-z0-9+]{32,}={0,2}/g, confirm: match => /\d/.test(match) && /[A-Za-z]/.test(match) },
  { name: 'homePath', pattern: /(?:\/home\/|C:\\Users\\)(?!<USER>)[A-Za-z0-9._-]+/i },
]

function findResidue(text) {
  const found = []
  for (const suspect of SUSPECTS) {
    const matches = String(text).match(new RegExp(suspect.pattern.source, suspect.pattern.flags.includes('g') ? suspect.pattern.flags : `${suspect.pattern.flags}g`)) || []
    const hit = matches.find(match => !suspect.confirm || suspect.confirm(match))
    if (hit) found.push({ name: suspect.name, sample: hit.slice(0, 12) + (hit.length > 12 ? '...' : '') })
  }
  return found
}

module.exports = { redact, findResidue, RULES }
