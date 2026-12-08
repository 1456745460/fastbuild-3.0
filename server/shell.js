/** 远程 shell 命令拼装：与部署、备份共用同一套引用与命名规则。 */

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`
}

/**
 * 备份目标重名时停止；切换失败时把旧目标移回去，避免线上目标丢失。
 */
export function buildSpringbootPublishCommand(target, staged, backup) {
  const collisionMessage = shellQuote(`备份文件已存在：${backup}`)
  const rollbackMessage = shellQuote(`发布失败，已回滚旧版本：${target}`)
  const q = shellQuote
  return (
    'set -e; ' +
    `if [ -e ${q(backup)} ] || [ -L ${q(backup)} ]; then ` +
    `echo ${collisionMessage} >&2; exit 73; fi; ` +
    'moved=0; ' +
    `if [ -e ${q(target)} ] || [ -L ${q(target)} ]; then ` +
    `mv -- ${q(target)} ${q(backup)}; moved=1; fi; ` +
    `if ! mv -- ${q(staged)} ${q(target)}; then ` +
    `if [ "$moved" = "1" ]; then mv -- ${q(backup)} ${q(target)}; echo ${rollbackMessage} >&2; fi; ` +
    'exit 1; fi'
  )
}

export function buildVitePublishCommand(target, archive, prepared, backup) {
  const collisionMessage = shellQuote(`备份目录已存在：${backup}`)
  const rollbackMessage = shellQuote(`发布失败，已回滚旧版本：${target}`)
  const q = shellQuote
  return (
    'set -e; ' +
    `mkdir -p -- ${q(prepared)}; ` +
    `if unzip -oq ${q(archive)} -d ${q(prepared)}; then :; ` +
    `elif python3 -m zipfile -e ${q(archive)} ${q(prepared)}; then :; ` +
    `elif python -m zipfile -e ${q(archive)} ${q(prepared)}; then :; ` +
    `else rm -rf -- ${q(prepared)}; exit 1; fi; ` +
    `if [ -e ${q(backup)} ] || [ -L ${q(backup)} ]; then ` +
    `echo ${collisionMessage} >&2; rm -rf -- ${q(prepared)}; exit 73; fi; ` +
    'moved=0; ' +
    `if [ -e ${q(target)} ] || [ -L ${q(target)} ]; then ` +
    `mv -- ${q(target)} ${q(backup)}; moved=1; fi; ` +
    `if ! mv -- ${q(prepared)} ${q(target)}; then ` +
    `rm -rf -- ${q(prepared)}; ` +
    `if [ "$moved" = "1" ]; then mv -- ${q(backup)} ${q(target)}; echo ${rollbackMessage} >&2; fi; ` +
    'exit 1; fi'
  )
}

export function buildDeleteCommand(paths) {
  return `rm -rf -- ${paths.map(shellQuote).join(' ')}`
}

/** 清理上一次部署残留的临时文件（固定前缀 + 通配符，前缀本身仍被引号保护）。 */
export function buildStaleUploadCleanup(paths, { recursive = false } = {}) {
  const pattern = paths.map((item) => `${shellQuote(item)}*`).join(' ')
  return `${recursive ? 'rm -rf' : 'rm -f'} -- ${pattern}`
}
