<template>
  <Teleport to="body">
    <dialog v-if="src" ref="dialog" class="image-dialog" :aria-label="title" aria-modal="true" @cancel.prevent="emit('close')" @keydown.esc.stop.prevent="emit('close')" @click.self="emit('close')">
      <div class="image-dialog-bar">
        <span>{{ t('chats.image') }} <span class="zoom-level">{{ Math.round(scale * 100) }}%</span></span>
        <button type="button" class="close-button" :aria-label="t('common.close')" @click="emit('close')">×</button>
      </div>
      <div class="image-stage" @wheel.prevent="zoom" @pointerdown="startDrag" @pointermove="drag" @pointerup="endDrag" @pointercancel="endDrag" @click="onStageClick" @dblclick="reset">
        <img :src="src" :alt="t('chats.image')" class="image-large" draggable="false"
          :style="{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }">
      </div>
    </dialog>
  </Teleport>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from '../../i18n/useI18n'

const MIN_SCALE = 0.2
const MAX_SCALE = 8

const props = defineProps({ src: { type: String, default: null } })
const emit = defineEmits(['close'])
const { t } = useI18n()
const title = computed(() => t('chats.enlargeImage', { name: t('chats.image') }))
const dialog = ref(null)
const scale = ref(1)
const offset = ref({ x: 0, y: 0 })
let last = null
let pointerStartedOnImage = false
let pointerMoved = false

function reset() {
  scale.value = 1
  offset.value = { x: 0, y: 0 }
  last = null
}

// Zooms around the middle of the page: an image that was not dragged stays centered.
function zoom(event) {
  const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale.value * Math.exp(-event.deltaY * 0.0015)))
  const ratio = next / scale.value
  offset.value = { x: offset.value.x * ratio, y: offset.value.y * ratio }
  scale.value = next
}

function startDrag(event) {
  if (event.button !== 0) return
  pointerStartedOnImage = event.target.closest('.image-large') !== null
  pointerMoved = false
  last = { x: event.clientX, y: event.clientY }
  event.currentTarget.setPointerCapture?.(event.pointerId)
}

function drag(event) {
  if (!last) return
  if (event.clientX !== last.x || event.clientY !== last.y) pointerMoved = true
  offset.value = { x: offset.value.x + event.clientX - last.x, y: offset.value.y + event.clientY - last.y }
  last = { x: event.clientX, y: event.clientY }
}

function endDrag() { last = null }

function onStageClick(event) {
  if (event.target === event.currentTarget && !pointerStartedOnImage && !pointerMoved) emit('close')
  pointerStartedOnImage = false
  pointerMoved = false
}

watch(() => props.src, async src => {
  reset()
  if (!src) return
  await nextTick()
  dialog.value?.showModal()
}, { immediate: true })
</script>

<style scoped>
.image-dialog { position: fixed; inset: 0; z-index: 10000; box-sizing: border-box; width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; padding: 3.5rem 1rem; border: 0; background: rgb(0 0 0 / 92%); color: white; overflow: hidden; }
.image-dialog[open] { display: flex; flex-direction: column; }
.image-dialog-bar { position: absolute; top: 0.5rem; left: 1rem; right: 1rem; z-index: 1; display: flex; align-items: center; justify-content: space-between; gap: 1rem; height: 2.5rem; }
.zoom-level { margin-left: 0.5rem; opacity: 0.6; font-size: var(--fs-caption); }
.close-button { padding: 0.25rem 0.75rem; border: 0; border-radius: var(--radius-sm); background: transparent; color: white; font-size: var(--fs-section); cursor: pointer; }
.image-stage { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; cursor: grab; touch-action: none; }
.image-stage:active { cursor: grabbing; }
.image-large { display: block; max-width: 100%; max-height: 100%; margin: 0; object-fit: contain; user-select: none; }
</style>
