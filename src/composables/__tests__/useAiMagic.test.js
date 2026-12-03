// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { useAiMagic } from '../useAiMagic'

afterEach(() => vi.unstubAllGlobals())

it('associates AI Doc results with the corresponding call IDs', async () => {
  let listener
  let secondCallBeforeResult
  let editor
  vi.stubGlobal('electronAPI', {
    onEditChunk: (fn) => {
      listener = fn
      return () => {}
    },
    runDocAgent: vi.fn(async ({ requestId }) => {
      const event = (type, id, extra) => listener({ type, id, requestId, name: 'wiki', ...extra })
      event('tool_call', 'a', { input: { page: 'A' } })
      event('tool_call', 'b', { input: { page: 'B' } })
      event('tool_result', 'other', { result: 'unrelated' })
      secondCallBeforeResult = editor.messages.value.at(-1).toolCalls[1].result
      event('tool_result', 'a', { result: 'alpha' })
      event('tool_result', 'b', { result: 'beta' })
      listener({ type: 'done', requestId })
    }),
  })

  const app = createApp({
    setup() {
      editor = useAiMagic()
      return () => null
    },
  })
  app.use(createPinia())
  app.mount(document.createElement('div'))
  try {
    await editor.send('Read A and B')
    expect(secondCallBeforeResult).toBeNull()
    expect(editor.messages.value.at(-1).toolCalls).toMatchObject([
      { id: 'a', input: { page: 'A' }, result: 'alpha' },
      { id: 'b', input: { page: 'B' }, result: 'beta' },
    ])
  } finally {
    app.unmount()
  }
})
