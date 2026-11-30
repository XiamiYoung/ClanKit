import { computed, ref } from 'vue'
import { v4 as uuidv4 } from 'uuid'
import { useChatsStore } from '../stores/chats'
import { useAgentsStore } from '../stores/agents'
import { useI18n } from '../i18n/useI18n'
import { parseMentions } from '../utils/mentions'

/**
 * Adds a message to the reply an external member is working on, without stopping it.
 * `steerableKeys` holds "chatId:agentId" for the running members that accept this.
 */
export function useSteering({ steerableKeys, activeRunning, inputText }) {
  const chatsStore = useChatsStore()
  const agentsStore = useAgentsStore()
  const { t } = useI18n()

  const membersOf = chatId => [...steerableKeys]
    .filter(key => key.startsWith(`${chatId}:`))
    .map(key => key.slice(chatId.length + 1))

  const canSteer = computed(() => !!activeRunning.value && membersOf(chatsStore.activeChatId).length > 0)

  const notice = ref('')
  let noticeToken = 0
  function show(message) {
    const mine = ++noticeToken
    notice.value = message
    if (message) setTimeout(() => { if (noticeToken === mine) notice.value = '' }, 6000)
  }

  /** The steerable member the text is meant for, `undefined` if unclear, `null` if for someone else. */
  function target(chatId, text) {
    const members = membersOf(chatId)
    const chat = chatsStore.chats.find(c => c.id === chatId)
    const everyone = [...new Set([...(chat?.groupAgentIds || []), ...members])]
      .map(id => agentsStore.getAgentById(id)).filter(Boolean)
    const { mentions, mentionAll } = parseMentions(text, everyone)
    if (mentionAll) return members.length === 1 ? members[0] : undefined
    if (!mentions.length) return members.length === 1 ? members[0] : undefined
    const named = mentions.filter(id => members.includes(id))
    if (!named.length) return null
    return named.length === 1 ? named[0] : undefined
  }

  let sending = false

  /** Returns false when steering does not apply, so the usual path should handle the message. */
  async function trySteer(chatId, text) {
    if (!activeRunning.value || !membersOf(chatId).length || !window.electronAPI?.steerAgent) return false
    const agentId = target(chatId, text)
    if (agentId === null) return false
    if (agentId === undefined) { show(t('external.steerChoose')); return true }
    if (sending) return true
    sending = true
    show('')
    try {
      const id = uuidv4()
      const result = await window.electronAPI.steerAgent({ chatId, agentId, messageId: id, text })
        .catch(error => ({ success: false, error: error.message }))
      if (!result?.success) {
        show(t('external.steerFailed', { detail: result?.error || '' }))
        return true
      }
      // Marked so that stopping the reply does not take this for the prompt that started the turn.
      await chatsStore.addMessage(chatId, { id, role: 'user', content: text, steered: true })
      if (inputText.value.trim() === text) inputText.value = ''
      return true
    } finally {
      sending = false
    }
  }

  return { canSteer, notice, trySteer }
}
