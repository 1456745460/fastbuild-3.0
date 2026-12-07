import { reactive } from 'vue'
import { api, eventStream } from './api/client.js'

export const store = reactive({
  projects: [],
  servers: [],
  jdkList: [],
  jdkScanned: false,
  jdkScan: { running: false, current: 0, total: 0, message: '' },
  maven: {
    repo_dir: '',
    settings_file: '',
    mvn_command: '',
  },
  projectsLoaded: false,
  serversLoaded: false,
})

let jdkScanPromise = null

/** 扫描本机 JDK；多页面共用同一次扫描，进度写入 store。 */
export function scanJdk({ onProgress, onResult } = {}) {
  if (jdkScanPromise) return jdkScanPromise
  store.jdkScan = { running: true, current: 0, total: 0, message: '正在扫描 JDK...' }
  jdkScanPromise = new Promise((resolve, reject) => {
    let settled = false
    const source = eventStream('/jdk/scan')
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      store.jdkScan.running = false
      source.close()
      jdkScanPromise = null
      callback(value)
    }

    source.addEventListener('progress', (event) => {
      const data = JSON.parse(event.data)
      store.jdkScan = { running: true, ...data }
      onProgress?.(data)
    })
    source.addEventListener('result', (event) => {
      const data = JSON.parse(event.data)
      store.jdkList = data.jdkList
      store.jdkScanned = true
      onResult?.(data.jdkList)
      finish(resolve, data.jdkList)
    })
    source.addEventListener('error', (event) => {
      if (event.data) {
        let message = '扫描 JDK 失败'
        try {
          message = JSON.parse(event.data).message || message
        } catch {
          /* 保留默认错误文案 */
        }
        finish(reject, new Error(message))
        return
      }
      if (source.readyState === EventSource.CLOSED) {
        finish(reject, new Error('扫描 JDK 的连接已中断'))
      }
    })
  })
  return jdkScanPromise
}

export async function loadProjects() {
  const data = await api.get('/projects')
  store.projects = data.projects
  store.projectsLoaded = true
  return store.projects
}

export async function loadServers() {
  const data = await api.get('/servers')
  store.servers = data.servers
  store.serversLoaded = true
  return store.servers
}

export async function loadMaven() {
  const data = await api.get('/maven')
  store.maven = data.maven
  return store.maven
}

export function projectTypeLabel(type) {
  return { springboot: 'Spring Boot', vite: 'Vite', auto: 'Auto' }[type] || type
}

export function projectTypeTone(type) {
  return { springboot: 'blue', vite: 'purple', auto: 'neutral' }[type] || 'neutral'
}

export function formatSize(sizeBytes) {
  if (sizeBytes === null || sizeBytes === undefined) return '-'
  let value = Number(sizeBytes)
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (value < 1024 || unit === 'GB') {
      return unit === 'B' ? `${Math.trunc(value)} B` : `${value.toFixed(1)} ${unit}`
    }
    value /= 1024
  }
  return `${value.toFixed(1)} GB`
}
