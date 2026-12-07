<template>
  <span class="subscription-usage" data-tooltip-wide v-tooltip="description">
    <SubscriptionUsageRing :five-hour="usage?.fiveHour ?? null" :weekly="usage?.weekly ?? null" :label="`${name} ${description}`" :provider-type="providerType" />
  </span>
</template>

<script setup>
import { computed, watch } from 'vue'
import { useI18n } from '../../i18n/useI18n'
import { refreshSubscriptionUsage, subscriptionUsage } from '../../composables/subscriptionUsage'
import SubscriptionUsageRing from './SubscriptionUsageRing.vue'

const props = defineProps({ providerId: { type: String, required: true }, name: { type: String, required: true }, providerType: { type: String, default: '' } })
const { t, locale } = useI18n()
const usage = computed(() => subscriptionUsage[props.providerId])
const percent = value => Number.isFinite(value) ? `${Math.round(value)}%` : t('external.usageUnavailable')
const reset = value => {
  if (!value) return t('external.usageUnavailable')
  if (!/^\d{4}-\d\d-\d\dT/.test(value)) return value.replace(/\s*\((?:[A-Za-z_+-]+(?:\/[A-Za-z_+-]+)+|(?:UTC|GMT)(?:[+-]\d{1,2}(?::?\d{2})?)?|[A-Z]{2,5})\)\s*$/i, '')
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? t('external.usageUnavailable') : new Intl.DateTimeFormat(locale?.value === 'zh' ? 'zh-CN' : 'en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)
}
const values = computed(() => ({ fiveHourReset: reset(usage.value?.fiveHourReset), weeklyReset: reset(usage.value?.weeklyReset) }))
const description = computed(() => t('external.usageDescription', { name: props.name, fiveHour: percent(usage.value?.fiveHour), weekly: percent(usage.value?.weekly), ...values.value }))
watch(() => props.providerId, id => { if (id && !subscriptionUsage[id]) refreshSubscriptionUsage(id) }, { immediate: true })
</script>

<style scoped>
.subscription-usage { display: inline-flex; flex: none; align-items: center; }
</style>
