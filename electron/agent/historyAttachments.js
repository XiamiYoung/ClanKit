/**
 * Turns the attachments of a message into content blocks, for the message being sent and for earlier
 * ones, so the model keeps seeing a file it was shown. Earlier messages store a preview, the text, or
 * only a path; a file that can no longer be read is reported as such.
 */
const fs = require('fs')

const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_TEXT_CHARS = 100000
const DATA_URL = /^data:(image\/[^;]+);base64,(.+)$/s

function _read(filePath, maxBytes) {
  try {
    const stat = fs.statSync(filePath)
    return stat.isFile() && stat.size <= maxBytes ? fs.readFileSync(filePath) : null
  } catch {
    return null
  }
}

function _imageData(att) {
  if (att.base64 && att.mediaType) return { mediaType: att.mediaType, data: att.base64 }
  const preview = DATA_URL.exec(att.preview || '')
  if (preview) return { mediaType: preview[1], data: preview[2] }
  const file = att.path && att.mediaType ? _read(att.path, MAX_IMAGE_BYTES) : null
  return file ? { mediaType: att.mediaType, data: file.toString('base64') } : null
}

const _missing = att => ({ type: 'text', text: `[Attached file ${att.name} is no longer available]` })

// Images are sent again only with the most recent user messages; older ones are named instead.
const IMAGE_REPLAY_MESSAGES = 3

// A provider turning down the file itself, as opposed to a network or server failure.
const REJECTED_FILE = /image|vision|multi-?modal|media.?type/i

/** True when this error reply means the model refused the files of the message before it. */
const isFileRejection = reply => !!reply?.isError && REJECTED_FILE.test(reply.errorDetail || reply.content || '')

/** `path` attachments add nothing: their path is already part of the message text. */
function attachmentBlocks(attachments, { images = true } = {}) {
  const blocks = []
  for (const att of attachments || []) {
    if (att.type === 'image' && !images) {
      blocks.push({ type: 'text', text: `[Image: ${att.name}]` })
    } else if (att.type === 'image') {
      const image = _imageData(att)
      blocks.push(image ? { type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } } : _missing(att))
    } else if (att.type === 'text') {
      const text = att.content || (att.path ? _read(att.path, MAX_TEXT_CHARS * 4)?.toString('utf8') : null)
      blocks.push(text
        ? { type: 'text', text: `--- Attached file: ${att.name} (${att.path}) ---\n${text.slice(0, MAX_TEXT_CHARS)}\n--- End of ${att.name} ---` }
        : _missing(att))
    } else if (att.type === 'folder') {
      blocks.push({ type: 'text', text: `[Attached folder: ${att.path}] The user attached this folder for context. ${att.preview || ''}` })
    }
  }
  return blocks
}

module.exports = { attachmentBlocks, isFileRejection, IMAGE_REPLAY_MESSAGES }
