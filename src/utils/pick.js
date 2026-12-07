import { api } from '../api/client.js'

export const isTauriRuntime =
  typeof window !== 'undefined' &&
  (window.location.protocol === 'tauri:' || window.location.hostname === 'tauri.localhost')

async function tauriDialog() {
  if (!isTauriRuntime) return null
  try {
    return await import('@tauri-apps/plugin-dialog')
  } catch {
    return null
  }
}

export async function pickDirectory(prompt) {
  const dialog = await tauriDialog()
  if (dialog) {
    try {
      const picked = await dialog.open({ directory: true, multiple: false, title: prompt })
      if (typeof picked === 'string') return picked
      if (Array.isArray(picked) && picked.length) return picked[0]
      return null
    } catch {
      /* 回退到本地服务选择 */
    }
  }
  const data = await api.post('/fs/pick-directory', { prompt })
  return data.path || null
}

export async function pickFile(prompt, filters = []) {
  const dialog = await tauriDialog()
  if (dialog) {
    try {
      const picked = await dialog.open({
        directory: false,
        multiple: false,
        title: prompt,
        filters: filters.length ? [{ name: '文件', extensions: filters }] : undefined,
      })
      if (typeof picked === 'string') return picked
      if (Array.isArray(picked) && picked.length) return picked[0]
      return null
    } catch {
      /* 回退到本地服务选择 */
    }
  }
  const data = await api.post('/fs/pick-file', { prompt, filters })
  return data.path || null
}
