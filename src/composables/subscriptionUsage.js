import { reactive } from 'vue'

export const subscriptionUsage = reactive({})
const requests = new Map()

export async function refreshSubscriptionUsage(providerId, force = false) {
  if (!providerId || !window.electronAPI?.external?.subscriptionUsage) return
  const previous = requests.get(providerId)
  if (previous && !force) return previous
  if (previous) await previous
  const request = window.electronAPI.external.subscriptionUsage(providerId)
    .catch(() => ({ success: false }))
  requests.set(providerId, request)
  try {
    subscriptionUsage[providerId] = await request
  } finally {
    if (requests.get(providerId) === request) requests.delete(providerId)
  }
}
