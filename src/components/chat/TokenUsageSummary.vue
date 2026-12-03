<template>
  <div class="usage-control" @mouseenter="hovered = true" @mouseleave="hovered = false" @keydown.esc="close">
    <button type="button" class="usage-button" :aria-label="t('chats.tokenUsage')" :aria-expanded="visible" :aria-describedby="visible ? tooltipId : undefined" @focus="focused = true" @blur="focused = false" @click="pinned = !pinned">
      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 20h16M6 16v-4M12 16V5M18 16V9" />
      </svg>
    </button>
    <div v-if="visible" :id="tooltipId" class="usage-popover" role="tooltip" data-testid="token-usage">
      <div class="usage-title">{{ t('chats.tokenUsage') }}</div>
      <div class="usage-row"><span>{{ t(complete ? 'chats.tokenIn' : 'chats.tokenReportedInput') }}</span><strong>{{ formatTokenCount(usage.fullInput) }}</strong></div>
      <template v-if="usage.cacheRead != null">
        <div class="usage-row" :title="t(uncachedKnown ? 'chats.tokenUncachedHint' : 'chats.tokenOtherInputHint')"><span>{{ t(uncachedKnown ? 'chats.tokenUncached' : 'chats.tokenOtherInput') }}</span><strong>{{ formatTokenCount(uncachedInput) }}</strong></div>
        <div class="usage-row" :title="t('chats.tokenCachedHint')"><span>{{ t('chats.tokenCached') }}</span><strong>{{ formatTokenCount(usage.cacheRead) }}<span v-if="usage.cachePercent != null" class="usage-percent"> {{ ' ' + usage.cachePercent + '%' }}</span></strong></div>
        <div class="usage-row" :title="t('chats.tokenCacheWriteHint')"><span>{{ t('chats.tokenCacheWrite') }}</span><strong>{{ uncachedKnown ? formatTokenCount(usage.cacheWrite) : t('chats.tokenNotReported') }}</strong></div>
      </template>
      <template v-else>
        <div class="usage-unknown">{{ t('chats.tokenCacheUnknown') }}</div>
        <div v-if="usage.cacheWrite != null" class="usage-row" :title="t('chats.tokenCacheWriteHint')"><span>{{ t('chats.tokenCacheWrite') }}</span><strong>{{ formatTokenCount(usage.cacheWrite) }}</strong></div>
      </template>
      <div class="usage-row"><span>{{ t('chats.tokenOut') }}</span><strong>{{ formatTokenCount(usage.output) }}</strong></div>
      <div class="usage-row"><span>{{ t(complete ? 'chats.tokenTotal' : 'chats.tokenPartialTotal') }}</span><strong>{{ formatTokenCount(usage.total) }}</strong></div>
      <div v-if="hasCostInfo" class="usage-row usage-cost" :title="t(hasCost ? 'chats.estimatedCostHint' : 'chats.estimatedCostUnavailableHint')"><span>{{ t('chats.estimatedCost') }}</span><strong>{{ formattedCost }}</strong></div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { useI18n } from '../../i18n/useI18n'

const props = defineProps({ usage: { type: Object, required: true } })
const { t } = useI18n()
const hovered = ref(false)
const focused = ref(false)
const pinned = ref(false)
const visible = computed(() => hovered.value || focused.value || pinned.value)
const complete = computed(() => props.usage.cacheRead != null && props.usage.cacheComplete)
const hasCostInfo = computed(() => Object.hasOwn(props.usage, 'roundCostUsd'))
const hasCost = computed(() => Number.isFinite(props.usage.roundCostUsd) && props.usage.roundCostUsd >= 0)
const formattedCost = computed(() => !hasCost.value ? 'N/A' : props.usage.roundCostUsd > 0 && props.usage.roundCostUsd < 0.0001 ? '<$0.0001' : `$${props.usage.roundCostUsd.toFixed(4)}`)
const uncachedKnown = computed(() => Number.isFinite(props.usage.cacheWrite) && props.usage.cacheWrite >= 0 && props.usage.cacheWrite <= props.usage.input)
const uncachedInput = computed(() => uncachedKnown.value ? props.usage.input - props.usage.cacheWrite : props.usage.input)
const tooltipId = `usage-tooltip-${Math.random().toString(36).slice(2)}`
function close(event) {
  pinned.value = false
  hovered.value = false
  focused.value = false
  event.target?.blur?.()
}
function formatTokenCount(count) {
  if (!count) return '0'
  if (count < 1000) return count.toString()
  if (count < 1000000) return (count / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return (count / 1000000).toFixed(2).replace(/\.?0+$/, '') + 'M'
}
</script>

<style scoped>
.usage-control { position: relative; display: inline-flex; align-items: center; }
.usage-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.25rem;
  height: 1.25rem;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.usage-button:hover, .usage-button:focus-visible { color: var(--text-primary); background: var(--bg-hover); }
.usage-button:focus-visible { outline: 1px solid var(--text-secondary); outline-offset: 1px; }
.usage-popover {
  position: absolute;
  bottom: 100%;
  left: 0;
  z-index: 50;
  width: max-content;
  min-width: 10.5rem;
  padding: 0.65rem 0.75rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-card);
  color: var(--text-secondary);
  box-shadow: 0 0.3rem 1rem var(--shadow-hover);
  font-size: var(--fs-small);
}
.usage-cost { margin-top: 0.3rem; padding-top: 0.3rem; border-top: 1px solid var(--border); }
.usage-title { margin-bottom: 0.4rem; color: var(--text-primary); font-weight: 600; }
.usage-row { display: flex; justify-content: space-between; gap: 1.5rem; line-height: 1.55; }
.usage-row strong { color: var(--text-primary); font-family: 'JetBrains Mono', monospace; font-weight: 500; white-space: nowrap; }
.usage-percent { color: var(--text-muted); }
.usage-unknown { line-height: 1.55; }
</style>
