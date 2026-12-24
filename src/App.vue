<script setup lang="ts">
import { computed } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import AppLayout from '@/components/layout/AppLayout.vue'
import LockScreen from '@/views/LockScreen.vue'

const settingsStore = useSettingsStore()
const isLocked = computed(() => settingsStore.settings.lock.enabled && settingsStore.locked)
</script>

<template>
  <LockScreen v-if="isLocked" />
  <AppLayout v-else />
</template>
