// Stand-in for the Agent SDK: records what the app sends and replays a scripted answer.
export const PRO = { subscriptionType: 'Claude Pro', apiProvider: 'firstParty' }

export function fakeSdk({ account = PRO, accountError, accountHangs = false, models = [], script } = {}) {
  const sessions = []
  return {
    sessions,
    query({ prompt, options }) {
      let notifyPush
      const firstPush = new Promise(resolve => { notifyPush = resolve })
      const session = { options, pushed: [], inputClosed: false, closed: false, interrupts: 0 }
      sessions.push(session)
      ;(async () => {
        for await (const message of prompt) {
          session.pushed.push(message)
          notifyPush()
        }
        session.inputClosed = true
      })()
      async function* answer() {
        await firstPush
        if (script) yield* script(session)
      }
      const messages = answer()
      return {
        accountInfo: () => {
          if (accountHangs) return new Promise(() => {})
          return accountError ? Promise.reject(accountError) : Promise.resolve(account)
        },
        supportedModels: async () => models,
        interrupt: async () => {
          session.interrupts++
          session.onInterrupt?.()
        },
        close: () => { session.closed = true },
        [Symbol.asyncIterator]: () => messages,
      }
    },
  }
}

export const tick = () => new Promise(resolve => setImmediate(resolve))
