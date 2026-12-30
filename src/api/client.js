export const isTauri =
  typeof window !== 'undefined' &&
  (window.location.protocol === 'tauri:' || window.location.hostname === 'tauri.localhost')

const TAURI_FALLBACK_BASE = 'http://127.0.0.1:47821'

// 桌面版空闲时会回收服务。每次请求先向 Rust 获取本次进程的连接信息，
// 只合并正在进行的唤醒，避免缓存已经退出的子进程或重放写请求。
let runtimePromise = null

export function runtimeInfo() {
  if (!isTauri) return Promise.resolve(null)
  if (!runtimePromise) {
    runtimePromise = import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('fastbuild_runtime'))
      .catch((error) => { throw new ApiError(String(error), 0) })
      .finally(() => { runtimePromise = null })
  }
  return runtimePromise
}

export async function setIdleExit(allowExit) {
  if (!isTauri) return
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('fastbuild_visibility', { allowExit })
}

export const API_BASE = isTauri ? TAURI_FALLBACK_BASE : import.meta.env.VITE_API_BASE || ''

async function resolveConnection() {
  const runtime = await runtimeInfo()
  return {
    base: runtime?.base || API_BASE,
    token: runtime?.token || '',
  }
}

export class ApiError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

async function request(path, { method = 'GET', body } = {}) {
  const { base, token } = await resolveConnection()
  const options = { method, headers: {} }
  if (token) options.headers['X-FastBuild-Token'] = token
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  let response
  try {
    response = await fetch(`${base}/api${path}`, options)
  } catch {
    throw new ApiError('无法连接本地 FastBuild 服务，请确认服务已启动', 0)
  }
  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { error: text }
    }
  }
  if (!response.ok) {
    throw new ApiError(data?.error || `请求失败（${response.status}）`, response.status)
  }
  return data
}

export const api = {
  get: (path) => request(path),
  post: (path, body) => request(path, { method: 'POST', body }),
  put: (path, body) => request(path, { method: 'PUT', body }),
  delete: (path) => request(path, { method: 'DELETE' }),
}

/** EventSource 无法设置请求头，token 走 query 参数（仅本机回环使用）。 */
export async function eventStream(path) {
  const { base, token } = await resolveConnection()
  const separator = path.includes('?') ? '&' : '?'
  const url = token
    ? `${base}/api${path}${separator}token=${encodeURIComponent(token)}`
    : `${base}/api${path}`
  return new EventSource(url)
}
