<template>
  <svg class="usage-ring" viewBox="0 0 40 40" role="img" :aria-label="label" width="34" height="34">
    <g v-for="ring in rings" :key="ring.name" :class="['ring', ring.name]" :style="ring.value === null ? null : { '--ring-color': ring.color }">
      <circle class="track" cx="20" cy="20" :r="ring.r" />
      <circle v-if="ring.value !== null && ring.value > 0" class="progress" cx="20" cy="20" :r="ring.r" pathLength="100" :stroke-dasharray="`${ring.value} 100`" transform="rotate(-90 20 20)" />
    </g>
    <circle v-if="logo" class="logo-backing" cx="20" cy="20" r="9.4" />
    <image v-if="logo" :href="logo" x="14" y="14" width="12" height="12" />
  </svg>
</template>

<script setup>
import { computed } from 'vue'
import openaiLogo from '../../assets/avatars/featured/openai.svg'
import anthropicLogo from '../../assets/avatars/featured/anthropic.svg'

const props = defineProps({ fiveHour: { type: Number, default: null }, weekly: { type: Number, default: null }, label: { type: String, required: true }, providerType: { type: String, default: '' } })
const logo = computed(() => ({ codex: openaiLogo, claude_code: anthropicLogo }[props.providerType]))
const normalize = value => Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null
// The arcs show what is left: green from 70%, amber from 20%, red below that.
const color = left => left >= 70 ? '#22b35e' : left >= 20 ? '#f5a524' : '#ef5350'
const rings = computed(() => [['outer', 18.2, props.fiveHour], ['inner', 12.4, props.weekly]].map(([name, r, raw]) => {
  const value = normalize(raw)
  return { name, r, value, color: color(value ?? 0) }
}))
</script>

<style scoped>
.usage-ring { flex: none; display: block; overflow: visible; }
circle.track, .progress { fill: none; stroke-width: 2.5; }
/* Translucent, so the unfilled part stays pale on light pages and quiet on dark panels. */
.track { stroke: rgb(140 142 160 / 0.24); }
/* Keeps the dark OpenAI mark readable on dark panels; it disappears into light ones. */
.logo-backing { fill: white; }
.progress { stroke: var(--ring-color); stroke-linecap: round; transition: stroke 300ms ease, stroke-dasharray 300ms ease; }
@media (prefers-reduced-motion: reduce) {
  .progress { transition: none; }
}
</style>
