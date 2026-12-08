/** 远程目录解析与校验：部署与备份共用同一套规则，避免两处判断不一致。 */
import posix from 'node:path/posix'

export function remoteDirError(message) {
  const error = new Error(message)
  error.statusCode = 400
  return error
}

/**
 * 规范化远端目标目录。
 * - 必须是绝对路径（相对路径与 ~ 在远端 shell 里语义不明确，之前会静默失败）
 * - 必须是可定位的具体目录（拒绝 /、.、..、../x）
 */
export function resolveRemoteDir(rawDir, { label = '服务器目录' } = {}) {
  const value = String(rawDir || '').trim()
  if (!value) throw remoteDirError(`${label}不能为空`)
  if (value.startsWith('~')) {
    throw remoteDirError(`${label}必须是绝对路径（以 / 开头），不能使用 ~，例如 /opt/app`)
  }
  if (!value.startsWith('/')) {
    throw remoteDirError(`${label}必须是绝对路径（以 / 开头）：${value}`)
  }
  const normalized = posix.normalize(value)
  if (['/', '.', '..'].includes(normalized) || normalized.startsWith('../')) {
    throw remoteDirError(`${label}必须是可定位的具体目录：${value}`)
  }
  return normalized.replace(/\/+$/, '') || '/'
}
