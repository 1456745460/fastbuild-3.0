<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import AppSidebar from './components/AppSidebar.vue'
import { api, isTauri, setIdleExit } from './api/client.js'

const route = useRoute()
const activeSession = ref(null)
const ready = ref(false)
const startupFailed = ref(false)
let pollTimer = null
let pollVersion = 0
let checkOnReturn = true

const POLL_INTERVAL_MS = 8000

const showBanner = computed(
  () =>
    activeSession.value &&
    ['running', 'stopping'].includes(activeSession.value.status) &&
    route.name !== 'deploy',
)

async function waitForServer() {
  for (let attempt = 0; attempt < (isTauri ? 1 : 50); attempt += 1) {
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
  const version = ++pollVersion
  clearTimeout(pollTimer)
  if (document.hidden || route.name === 'deploy') return
  checkOnReturn = true
  try {
    const data = await api.get('/deploys/active')
    if (version !== pollVersion) return
    activeSession.value = data.session
    checkOnReturn = Boolean(data.session)
  } catch {
    if (version !== pollVersion) return
    activeSession.value = null
  }
  // 桌面版只有一个窗口，空闲时没有其它页面会发起部署。
  if (!isTauri || activeSession.value) pollTimer = setTimeout(pollActive, POLL_INTERVAL_MS)
}

function onVisibilityChange() {
  if (isTauri) {
    const allowExit = document.hidden
      && ['projects', 'servers', 'jdk', 'maven'].includes(route.name)
      && !document.querySelector('[data-prevent-idle-exit]')
      && !Array.from(document.querySelectorAll('.el-overlay')).some((el) => el.getClientRects().length)
    setIdleExit(allowExit).catch(() => {
      // 无法通知桌面壳时保留窗口，等待下次可见性变化。
    })
  }
  if (document.hidden || !isTauri || checkOnReturn) pollActive()
}

watch(() => route.name, (current, previous) => {
  if (previous === 'deploy') checkOnReturn = true
  if (document.hidden) onVisibilityChange()
  else if (ready.value && (current === 'deploy' || previous === 'deploy')) pollActive()
})

onMounted(async () => {
  await waitForServer()
  document.addEventListener('visibilitychange', onVisibilityChange)
  if (document.hidden) onVisibilityChange()
  else pollActive()
})

onBeforeUnmount(() => {
  pollVersion++
  clearTimeout(pollTimer)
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
