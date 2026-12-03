/**
 * Memory extraction runs after the reply, without a completion signal. Wait until the app has started
 * it and the stored memory has stopped changing, or give up and let the item be graded on what is there.
 */
async function waitForMemory({ triggered, read, timeoutMs = 90000, quietMs = 8000, pollMs = 500 }) {
  const started = Date.now()
  let last = ''
  let since = started
  let memories = {}
  while (Date.now() - started < timeoutMs) {
    memories = read()
    const now = JSON.stringify(memories)
    if (now !== last) {
      last = now
      since = Date.now()
    }
    if (triggered() && Object.keys(memories).length && Date.now() - since >= quietMs) break
    await new Promise(resolve => setTimeout(resolve, pollMs))
  }
  return { triggered: triggered(), memories }
}

module.exports = { waitForMemory }
