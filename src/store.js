import { reactive } from 'vue'
import { api, eventStream } from './api/client.js'
import { formatSize } from '../shared/format.js'

export { formatSize }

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

const JDK_SCAN_TIMEOUT_MS = 90000

let jdkScanPromise = null

/** 扫描本机 JDK；多页面共用同一次扫描，进度写入 store。 */
export function scanJdk({ onProgress, onResult } = {}) {
  if (jdkScanPromise) return jdkScanPromise
  store.jdkScan = { running: true, current: 0, total: 0, message: '正在扫描 JDK...' }
  jdkScanPromise = runJdkScan({ onProgress, onResult })
  return jdkScanPromise
}

function runJdkScan({ onProgress, onResult }) {
  return new Promise((resolve, reject) => {
    let settled = false
    let source = null
    let timer = 0

    const finish = (callback, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      store.jdkScan.running = false
      try {
        source?.close()
      } catch {
        /* 已关闭 */
      }
      jdkScanPromise = null
      callback(value)
    }

    // 服务未启动时 EventSource 会停在 CONNECTING 并不断重连，必须靠超时兜底，
    // 否则 jdkScanPromise 永不 settle，后续所有页面都拿到同一个悬挂 Promise。
    timer = setTimeout(() => {
      finish(reject, new Error('扫描 JDK 超时，请确认本地服务正常后重试'))
    }, JDK_SCAN_TIMEOUT_MS)

    eventStream('/jdk/scan')
      .then((stream) => {
        if (settled) {
          stream.close()
          return
        }
        source = stream
        stream.addEventListener('progress', (event) => {
          const data = JSON.parse(event.data)
          store.jdkScan = { running: true, ...data }
          onProgress?.(data)
        })
        stream.addEventListener('result', (event) => {
          const data = JSON.parse(event.data)
          store.jdkList = data.jdkList
          store.jdkScanned = true
          onResult?.(data.jdkList)
          finish(resolve, data.jdkList)
        })
        stream.addEventListener('error', (event) => {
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
          if (stream.readyState === EventSource.CLOSED) {
            finish(reject, new Error('扫描 JDK 的连接已中断'))
          }
        })
      })
      .catch((error) => {
        finish(reject, new Error(error?.message || '扫描 JDK 失败'))
      })
  })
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
