import { reactive, ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import { useChatsStore } from '../stores/chats'
import { useAgentsStore } from '../stores/agents'
import { useI18n } from '../i18n/useI18n'
import { parseMentions } from '../utils/mentions'
import { resolveLongBlobs } from '../utils/chatSendPayload.mjs'

export const STEER_DELAY_SECONDS = 5

const NONE = Object.freeze({ countdown: null, pending: [], queue: [] })

/**
 * Messages the user sends while a reply is running, for every kind of member. After a short
 * countdown a message is steered into the reply, or the user queues it for after the turn.
 *
 * A message is in one place at a time: the countdown, `pending` (sent, not yet read) or the queue.
 * `steerableKeys` holds "chatId:agentId" for the running members that accept added messages.
 */
export function useFollowUps({ steerableKeys, send, restore }) {
  const chatsStore = useChatsStore()
  const agentsStore = useAgentsStore()
  const { t } = useI18n()

  const chats = reactive(new Map())
  const timers = new Map()
  let sequence = 0

  const view = chatId => chats.get(chatId) || NONE
  function state(chatId) {
    if (!chats.has(chatId)) chats.set(chatId, { countdown: null, pending: [], queue: [] })
    return chats.get(chatId)
  }

  const notice = ref('')
  let noticeToken = 0
  function show(message) {
    const mine = ++noticeToken
    notice.value = message
    setTimeout(() => { if (noticeToken === mine) notice.value = '' }, 6000)
  }

  const findChat = chatId => chatsStore.chats.find(chat => chat.id === chatId)

  const replying = chatId => [...new Set((findChat(chatId)?.messages || [])
    .filter(m => m.role === 'assistant' && m.streaming && !m.isWaitingIndicator && m.agentId)
    .map(m => m.agentId))]

  /** Who the message is meant for: some replying members, the user's choice, or nobody. */
  function recipients(chatId, text) {
    const active = replying(chatId)
    const everyone = [...new Set([...(findChat(chatId)?.groupAgentIds || []), ...active])]
      .map(id => agentsStore.getAgentById(id)).filter(Boolean)
    const { mentions, mentionAll } = parseMentions(text, everyone)
    const named = mentionAll ? everyone.map(agent => agent.id) : mentions
    if (named.length) return named.every(id => active.includes(id)) ? { ids: named } : { ids: [] }
    if (active.length > 1) return { ids: [], choose: active }
    return { ids: active }
  }

  function canSteer(chatId, item) {
    if (!findChat(chatId)?.isRunning) return false
    const { ids, choose } = recipients(chatId, item.text)
    const targets = choose || ids
    return targets.length > 0 && targets.every(id => steerableKeys.has(`${chatId}:${id}`))
  }

  /** The members the user can pick from, with their names. */
  const choices = chatId => replying(chatId).map(id => ({ id, name: agentsStore.getAgentById(id)?.name || id }))

  function stopTimer(chatId) {
    clearInterval(timers.get(chatId))
    timers.delete(chatId)
  }

  function enqueue(item) {
    const queue = state(item.chatId).queue
    if (queue.some(entry => entry.id === item.id)) return
    queue.push({ ...item, remaining: null, choosing: false })
    queue.sort((a, b) => a.seq - b.seq)
  }

  function take(chatId, id) {
    const current = state(chatId)
    if (current.countdown?.id === id) {
      stopTimer(chatId)
      const item = current.countdown
      current.countdown = null
      return item
    }
    const index = current.queue.findIndex(entry => entry.id === id)
    return index < 0 ? null : current.queue.splice(index, 1)[0]
  }

  function submit(chatId, draft) {
    const current = state(chatId)
    const earlier = current.countdown
    if (earlier) {
      if (earlier.choosing) queue(chatId, earlier.id)
      else steer(chatId, earlier.id)
    }
    const item = { ...draft, id: uuidv4(), chatId, seq: ++sequence, remaining: null, choosing: false }
    const { ids, choose } = recipients(chatId, item.text)
    if (!ids.length && !choose) {
      enqueue(item)
      return
    }
    current.countdown = { ...item, choosing: !!choose, remaining: choose ? null : STEER_DELAY_SECONDS }
    if (choose) return
    timers.set(chatId, setInterval(() => {
      const waiting = state(chatId).countdown
      if (!waiting) return stopTimer(chatId)
      waiting.remaining -= 1
      if (waiting.remaining <= 0) steer(chatId, waiting.id)
    }, 1000))
  }

  /** Send a waiting message into the running reply. Without `memberIds` the text decides who gets it. */
  async function steer(chatId, id, memberIds) {
    const current = state(chatId)
    const waiting = current.countdown?.id === id ? current.countdown : current.queue.find(entry => entry.id === id)
    if (!waiting) return
    const { ids, choose } = recipients(chatId, waiting.text)
    if (!memberIds && choose) {
      if (current.countdown?.id === id) stopTimer(chatId)
      waiting.choosing = true
      waiting.remaining = null
      return
    }
    const targets = memberIds || ids
    const item = take(chatId, id)
    const accepted = targets.length && targets.every(agentId => steerableKeys.has(`${chatId}:${agentId}`))
    if (!accepted || !window.electronAPI?.steerAgent) {
      enqueue(item)
      show(t('chats.steerUnavailable'))
      return
    }
    current.pending.push({ ...item, remaining: null, choosing: false, waiting: [...targets], read: false })
    const text = resolveLongBlobs(item.text, item.longBlobs)
    const attachments = JSON.parse(JSON.stringify(item.attachments || []))
    await Promise.all(targets.map(async agentId => {
      const result = await window.electronAPI.steerAgent({ chatId, agentId, messageId: item.id, text, attachments })
        .catch(error => ({ success: false, error: error.message }))
      if (!result?.success) release(chatId, item.id, agentId, true)
    }))
  }

  /** One recipient will not read the message (any more). Unread by all, it goes to the queue. */
  function release(chatId, id, agentId, refused = false) {
    const pending = state(chatId).pending
    const index = pending.findIndex(entry => entry.id === id)
    if (index < 0) return
    const entry = pending[index]
    entry.waiting = entry.waiting.filter(member => member !== agentId)
    if (entry.waiting.length) return
    pending.splice(index, 1)
    if (entry.read) return
    const { waiting, read, ...item } = entry
    enqueue(item)
    if (refused) show(t('chats.steerUnavailable'))
  }

  /** A member read these messages. `items` are the ones the chat does not show yet. */
  function takeApplied(chatId, agentId, ids) {
    const items = []
    let matched = false
    for (const id of ids || []) {
      const entry = view(chatId).pending.find(candidate => candidate.id === id)
      if (!entry) continue
      matched = true
      if (!entry.read) items.push(entry)
      entry.read = true
      release(chatId, id, agentId)
    }
    return { matched, items }
  }

  function onAgentEnd(chatId, agentId) {
    for (const entry of [...view(chatId).pending]) release(chatId, entry.id, agentId)
  }

  /** The turn is over: what is still waiting is sent as the next turn, one message at a time. */
  function onTurnEnd(chatId) {
    if (!chats.has(chatId)) return
    const current = state(chatId)
    if (current.countdown) enqueue(take(chatId, current.countdown.id))
    for (const entry of [...current.pending]) {
      for (const agentId of [...entry.waiting]) release(chatId, entry.id, agentId)
    }
    const next = current.queue.shift()
    if (next) send(next)
  }

  function queue(chatId, id) {
    if (state(chatId).countdown?.id === id) enqueue(take(chatId, id))
  }

  /** Take back the message in the countdown. False when there is none. */
  function cancel(chatId) {
    const waiting = view(chatId).countdown
    if (!waiting) return false
    restore(chatId, [take(chatId, waiting.id)])
    return true
  }

  function edit(chatId, id) {
    const item = take(chatId, id)
    if (item) restore(chatId, [item])
  }

  const remove = (chatId, id) => { take(chatId, id) }

  /** The reply was stopped: everything not read yet returns to the input, in the order sent. */
  function recallAll(chatId) {
    if (!chats.has(chatId)) return
    const current = state(chatId)
    stopTimer(chatId)
    const items = [current.countdown, ...current.pending.filter(entry => !entry.read), ...current.queue]
      .filter(Boolean).sort((a, b) => a.seq - b.seq)
    chats.delete(chatId)
    if (items.length) restore(chatId, items)
  }

  return { view, notice, choices, canSteer, submit, steer, queue, cancel, edit, remove, recallAll, takeApplied, onAgentEnd, onTurnEnd }
}
