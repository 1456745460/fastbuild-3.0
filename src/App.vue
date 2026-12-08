<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import AppSidebar from './components/AppSidebar.vue'
import { api } from './api/client.js'

const route = useRoute()
const activeSession = ref(null)
const ready = ref(false)
const startupFailed = ref(false)
let pollTimer = null

// 窗口不可见时不轮询；可见间隔也放宽，Tauri 常驻时不必每 5s 唤醒一次。
const POLL_INTERVAL_MS = 8000

const showBanner = computed(
  () =>
    activeSession.value &&
    ['running', 'stopping'].includes(activeSession.value.status) &&
    route.name !== 'deploy',
)

async function waitForServer() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      await api.get('/health')
      ready.value = true
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  }
  startupFailed.value = true
  ready.value = true
}

async function pollActive() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  try {
    const data = await api.get('/deploys/active')
    activeSession.value = data.session
  } catch {
    activeSession.value = null
  }
}

function onVisibilityChange() {
  if (document.visibilityState === 'visible') pollActive()
}

onMounted(async () => {
  await waitForServer()
  await pollActive()
  pollTimer = setInterval(pollActive, POLL_INTERVAL_MS)
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer)
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div class="app-shell">
    <AppSidebar />
    <main class="app-main">
      <div v-if="showBanner" class="deploy-banner">
        <span class="deploy-banner__pulse" />
        <span>正在部署「{{ activeSession.project.name }}」</span>
        <router-link :to="`/deploy/${activeSession.id}`">查看日志 →</router-link>
      </div>
      <div class="app-viewport">
        <div v-if="!ready" class="startup-screen">
          <span class="startup-mark">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M13.2 2 4.8 13.4h5.3L10 22l8.9-12h-5.6L13.2 2Z" fill="currentColor" />
            </svg>
          </span>
          <p>正在启动本地服务…</p>
        </div>
        <template v-else>
          <div v-if="startupFailed" class="startup-error">
            无法连接本地 FastBuild 服务，请确认服务已启动后重试。
          </div>
          <router-view />
        </template>
      </div>
    </main>
  </div>
</template>
