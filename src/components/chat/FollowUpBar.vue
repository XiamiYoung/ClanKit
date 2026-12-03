<template>
  <div v-if="rows.length || notice" class="fu-bar">
    <p v-if="notice" class="fu-notice" role="status">{{ notice }}</p>
    <div v-for="row in rows" :key="row.item.id" class="fu-row" :data-kind="row.kind">
      <span class="fu-label">{{ label(row) }}</span>
      <span class="fu-text" :title="row.item.text">{{ row.item.text }}</span>
      <span v-if="row.item.attachments?.length" class="fu-files">{{ t('chats.followUpFiles', { count: row.item.attachments.length }) }}</span>

      <span v-if="row.kind !== 'pending'" class="fu-actions">
        <template v-if="picking(row)">
          <span class="fu-label">{{ t('chats.steerTo') }}</span>
          <button
            v-for="member in followUps.choices(chatId)" :key="member.id" type="button"
            class="fu-btn fu-btn--primary" data-test="steer-member"
            @click="followUps.steer(chatId, row.item.id, [member.id])"
          >{{ member.name }}</button>
        </template>
        <button
          v-else type="button" class="fu-btn fu-btn--primary" data-test="steer"
          :disabled="!followUps.canSteer(chatId, row.item)"
          @click="followUps.steer(chatId, row.item.id)"
        >{{ row.item.remaining ? t('chats.steerSeconds', { seconds: row.item.remaining }) : t('chats.steer') }}</button>

        <template v-if="row.kind === 'countdown'">
          <button type="button" class="fu-btn" data-test="queue" @click="followUps.queue(chatId, row.item.id)">{{ t('chats.queue') }}</button>
          <button
            type="button" class="fu-btn fu-btn--icon" data-test="cancel"
            :aria-label="t('common.cancel')" v-tooltip="t('chats.followUpCancel')"
            @click="followUps.cancel(chatId)"
          >✕</button>
        </template>
        <template v-else>
          <button type="button" class="fu-btn" data-test="edit" @click="followUps.edit(chatId, row.item.id)">{{ t('common.edit') }}</button>
          <button type="button" class="fu-btn" data-test="remove" @click="followUps.remove(chatId, row.item.id)">{{ t('common.delete') }}</button>
        </template>
      </span>
    </div>
  </div>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from '../../i18n/useI18n'

const props = defineProps({
  followUps: { type: Object, required: true },
  chatId: { type: String, default: '' },
})

const { t } = useI18n()

const notice = computed(() => props.followUps.notice.value)

const rows = computed(() => {
  const { countdown, pending, queue } = props.followUps.view(props.chatId)
  return [
    ...pending.filter(item => !item.read).map(item => ({ kind: 'pending', item })),
    ...queue.map(item => ({ kind: 'queued', item })),
    ...(countdown ? [{ kind: 'countdown', item: countdown }] : []),
  ]
})

// Several members are replying: the user says which one.
const picking = row => row.item.choosing && props.followUps.choices(props.chatId).length > 1

function label(row) {
  if (row.kind === 'pending') return t('chats.steerSending')
  if (row.kind === 'queued') return t('chats.queued')
  return row.item.remaining ? t('chats.steerCountdown', { seconds: row.item.remaining }) : t('chats.steerChoose')
}
</script>

<style scoped>
.fu-bar { display: flex; flex-direction: column; gap: 0.375rem; margin: 0 1rem 0.5rem; }
.fu-notice { margin: 0; color: #DC2626; font-size: var(--fs-small); }
.fu-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--border, #E5E5EA);
  border-radius: var(--radius-md, 0.75rem);
  background: #F9FAFB;
  font-size: var(--fs-secondary);
}
.fu-label { color: #6B7280; font-weight: 600; white-space: nowrap; }
.fu-text { flex: 1; min-width: 8rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #1A1A1A; }
.fu-files { color: #6B7280; white-space: nowrap; }
.fu-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.375rem; margin-left: auto; }
.fu-btn {
  padding: 0.25rem 0.75rem;
  border: 1px solid var(--border, #E5E5EA);
  border-radius: var(--radius-sm, 0.5rem);
  background: #FFFFFF;
  color: #1A1A1A;
  font-size: var(--fs-secondary);
  font-weight: 600;
  cursor: pointer;
}
.fu-btn:hover:not(:disabled) { background: #F0F0F0; }
.fu-btn--primary {
  border-color: transparent;
  background: linear-gradient(135deg, #0F0F0F 0%, #1A1A1A 40%, #374151 100%);
  color: #FFFFFF;
}
.fu-btn--primary:hover:not(:disabled) { background: linear-gradient(135deg, #1A1A1A 0%, #2D2D2D 40%, #4B5563 100%); }
.fu-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.fu-btn--icon { padding: 0.25rem 0.5rem; }
</style>
