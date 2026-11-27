import { parentPort, workerData } from 'node:worker_threads'
import { handler } from './code-based-eval-handler.mjs'

parentPort.postMessage(await handler(workerData))
