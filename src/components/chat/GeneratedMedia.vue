<template>
  <div class="generated-media">
    <figure v-for="file in files" :key="file.path || file.url" class="generated-file"
      :class="{ 'generated-file-image': file.mimeType?.startsWith('image/') && file.url, 'generated-file-player': /^(audio|video)\//.test(file.mimeType || '') && file.url, 'generated-file-audio': file.mimeType?.startsWith('audio/'), 'generated-file-video': file.mimeType?.startsWith('video/') }">
      <template v-if="file.mimeType?.startsWith('image/') && file.url">
        <button type="button" class="image-button" :aria-label="t('chats.enlargeImage', { name: t('chats.image') })" @click="preview = file">
          <img :src="file.url" :alt="t('chats.image')" class="image-preview">
        </button>
        <button v-if="file.path" type="button" class="folder-button image-folder" :aria-label="t('common.openFolder')"
          :title="t('common.openFolder')" @click.stop="showInFolder(file.path)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
        </button>
      </template>
      <video v-else-if="file.mimeType?.startsWith('video/') && file.url" :src="file.url"
        class="video-preview" controls preload="metadata" :aria-label="file.name" />
      <audio v-else-if="file.mimeType?.startsWith('audio/') && file.url" :src="file.url"
        class="audio-preview" controls preload="metadata" :aria-label="file.name" />
      <button v-if="file.path && /^(audio|video)\//.test(file.mimeType || '') && file.url" type="button"
        class="folder-button image-folder" :aria-label="t('common.openFolder')" :title="t('common.openFolder')" @click.stop="showInFolder(file.path)">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
      </button>
      <figcaption v-if="!(/^(image|audio|video)\//.test(file.mimeType || '') && file.url)" class="file-caption">
        <span class="file-name">{{ file.name }}</span>
        <button v-if="file.path" type="button" class="folder-button" :aria-label="t('common.openFolder')" :title="t('common.openFolder')" @click="showInFolder(file.path)">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
        </button>
      </figcaption>
    </figure>
    <Teleport to="body">
      <dialog v-if="preview" ref="imageDialog" class="image-dialog" :aria-label="t('chats.enlargeImage', { name: t('chats.image') })"
        aria-modal="true" @cancel.prevent="preview = null">
        <div class="image-dialog-bar">
          <span>{{ t('chats.image') }}</span>
          <button type="button" class="close-button" :aria-label="t('common.close')" @click="preview = null">×</button>
        </div>
        <img :src="preview.url" :alt="t('chats.image')" class="image-large">
      </dialog>
    </Teleport>
  </div>
</template>

<script setup>
import { nextTick, ref, watch } from 'vue'
import { useI18n } from '../../i18n/useI18n'

defineProps({ files: { type: Array, default: () => [] } })
const { t } = useI18n()
const preview = ref(null)
const imageDialog = ref(null)
watch(preview, async file => {
  if (!file) return
  await nextTick()
  imageDialog.value?.showModal()
})
function showInFolder(path) { window.electronAPI?.showInFolder?.(path) }
</script>

<style scoped>
.generated-media { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 0.75rem; margin: 0.5rem 0; }
.generated-file { position: relative; margin: 0; max-width: min(100%, 24rem); border: 1px solid var(--border); border-radius: var(--radius-md); overflow: hidden; background: var(--bg-card); }
.generated-file-image { display: flex; flex: 0 1 auto; width: fit-content; border: 0; overflow: visible; background: transparent; }
.generated-file-player { overflow: visible; border: 0; background: transparent; }
.generated-file-audio { flex: 0 1 20rem; width: min(100%, 20rem); }
.generated-file-video { flex: 0 1 24rem; width: min(100%, 24rem); }
.image-button { display: block; width: 100%; padding: 0; border: 0; background: transparent; cursor: zoom-in; }
.image-preview { display: block; width: 100%; height: auto; margin: 0; border-radius: var(--radius-md); }
.video-preview { display: block; width: 100%; max-height: 20rem; aspect-ratio: 16 / 9; object-fit: contain; background: var(--primary); border-radius: var(--radius-md); }
.audio-preview { display: block; width: 100%; }
.file-caption { display: flex; align-items: center; gap: 0.75rem; padding: 0.5rem 0.75rem; color: var(--text-secondary); font-size: var(--fs-caption); }
.file-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.folder-button, .close-button { border: 0; border-radius: var(--radius-sm); cursor: pointer; }
.folder-button { padding: 0.3rem 0.5rem; color: var(--text-primary); background: var(--bg-hover); white-space: nowrap; }
.image-folder { position: absolute; top: 0; right: 0; z-index: 1; transform: translate(50%, -50%); display: flex; align-items: center; justify-content: center; width: 1.75rem; height: 1.75rem; padding: 0; border-radius: var(--radius-md); background: var(--primary); color: var(--bg-card); box-shadow: 0 1px 3px rgb(0 0 0 / 12%); opacity: 0; transition: background 0.15s, opacity 0.15s; }
.image-folder:hover { background: var(--primary-hover); }
.generated-file:hover .image-folder, .image-folder:focus-visible { opacity: 1; }
@media (hover: none) { .image-folder { opacity: 1; } }
.image-dialog { position: fixed; inset: 0; z-index: 10000; width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; padding: 1rem; border: 0; background: rgb(0 0 0 / 92%); color: white; }
.image-dialog-bar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; height: 2.5rem; }
.close-button { padding: 0.25rem 0.75rem; background: transparent; color: white; font-size: var(--fs-section); }
.image-large { display: block; max-width: 100%; max-height: calc(100% - 2.5rem); margin: auto; object-fit: contain; }
</style>
