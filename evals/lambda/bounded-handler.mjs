import { Worker } from 'node:worker_threads'

// The emulator does not enforce Lambda's managed-service timeout.
// Terminate each invocation's worker so trusted evaluator mistakes stay bounded.
export async function handler(event) {
  return new Promise(resolve => {
    const worker = new Worker(new URL('./invocation.mjs', import.meta.url), {
      workerData: event,
      resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
    })
    const finish = result => {
      clearTimeout(timer)
      worker.terminate()
      resolve(result)
    }
    const timer = setTimeout(() => finish({ error: { code: 'TIMEOUT', message: 'Evaluator exceeded 2 seconds' } }), 2000)
    worker.once('message', finish)
    worker.once('error', error => finish({ error: { code: 'USER_CODE_ERROR', message: error.message } }))
    worker.once('exit', code => {
      if (code !== 0) finish({ error: { code: 'USER_CODE_ERROR', message: `Evaluator worker exited: ${code}` } })
    })
  })
}
