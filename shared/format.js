/** 前后端共用的展示格式化。 */

export function formatSize(sizeBytes) {
  if (sizeBytes === null || sizeBytes === undefined) return '-'
  let value = Number(sizeBytes)
  if (!Number.isFinite(value)) return '-'
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (value < 1024 || unit === 'GB') {
      return unit === 'B' ? `${Math.trunc(value)} B` : `${value.toFixed(1)} ${unit}`
    }
    value /= 1024
  }
  return `${value.toFixed(1)} GB`
}
