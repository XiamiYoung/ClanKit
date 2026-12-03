/** The local Langfuse client for the dashboard tools. Keys come from the app's config.json and stay in memory. */
const { execFileSync } = require('child_process')
const os = require('os')
const path = require('path')

async function openLangfuse(app) {
  app.setName('ClanKit')
  app.setPath('userData', path.join(app.getPath('appData'), 'clankit'))
  await app.whenReady()
  const dataStore = require('../../electron/lib/dataStore')
  const config = dataStore.readJSON(dataStore.init().CONFIG_FILE, {})
  const { baseUrl, publicKey, secretKey } = config.langfuse || {}
  if (!baseUrl || !secretKey) throw new Error('config.json has no langfuse section')
  const { LangfuseClient } = require('@langfuse/client')
  const gitSetting = key => { try { return execFileSync('git', ['config', key], { cwd: __dirname, encoding: 'utf8' }).trim() } catch { return '' } }
  return {
    baseUrl,
    client: new LangfuseClient({ baseUrl, publicKey, secretKey }),
    secrets: [secretKey, publicKey, config.smtp?.pass, ...(config.providers || []).map(provider => provider.apiKey)],
    identity: [gitSetting('user.email'), gitSetting('user.name'), os.hostname()],
  }
}

module.exports = { openLangfuse }
