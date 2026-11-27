const { logger } = require('../../logger')
let sdk = null
let processor = null
let settingsKey = null

function initializeTracing(settings) {
  if (!settings?.enabled) return false
  try {
    if (!settings.baseUrl || !settings.publicKey || !settings.secretKey) throw new Error('Langfuse baseUrl, publicKey and secretKey are required')
    const url = new URL(settings.baseUrl)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid Langfuse URL protocol')
    const key = JSON.stringify([settings.baseUrl, settings.publicKey, settings.secretKey])
    if (settingsKey && settingsKey !== key) throw new Error('Langfuse connection changed; restart the app to apply it')
    if (!sdk) {
      const { NodeSDK } = require('@opentelemetry/sdk-node')
      const { LangfuseSpanProcessor } = require('@langfuse/otel')
      processor = new LangfuseSpanProcessor({
        baseUrl: settings.baseUrl, publicKey: settings.publicKey, secretKey: settings.secretKey,
        environment: 'local', timeout: 3, flushInterval: 2, mediaUploadEnabled: false,
      })
      sdk = new NodeSDK({ spanProcessors: [processor] })
      sdk.start()
      settingsKey = key
    }
    return true
  } catch (error) {
    // Do not log credentials, request objects, or restart agent execution.
    logger.warn('[tracing] tracing unavailable:', error.message)
    return false
  }
}

function enableLoopTracing(loop, metadata) {
  if (!initializeTracing(loop.config?.langfuse)) return
  try { require('./loopObserver').instrumentLoop(loop, metadata) }
  catch { logger.warn('[tracing] loop instrumentation unavailable') }
}

async function flushTracing() {
  try { await processor?.forceFlush() } catch { logger.warn('[tracing] trace flush failed') }
}

async function shutdownTracing() {
  try { await sdk?.shutdown() } catch { logger.warn('[tracing] trace shutdown failed') }
}

function setGenerationSink(fn, options) { require('./loopObserver').setGenerationSink(fn, options) }

module.exports = { initializeTracing, enableLoopTracing, flushTracing, shutdownTracing, setGenerationSink }
