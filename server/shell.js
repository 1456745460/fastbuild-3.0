/** 远程 shell 命令拼装：与部署、备份共用同一套引用与命名规则。 */

export function shellQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`
}

export function buildSpringbootPublishCommand(target, staged, backup) {
  const collisionMessage = shellQuote(`备份文件已存在：${backup}`)
  return (
    'set -e; ' +
    `if [ -e ${shellQuote(backup)} ] || [ -L ${shellQuote(backup)} ]; then ` +
    `echo ${collisionMessage} >&2; exit 73; fi; ` +
    `if [ -e ${shellQuote(target)} ] || [ -L ${shellQuote(target)} ]; then ` +
    `mv -- ${shellQuote(target)} ${shellQuote(backup)}; fi; ` +
    `mv -- ${shellQuote(staged)} ${shellQuote(target)}`
  )
}

export function buildVitePublishCommand(target, archive, prepared, backup) {
  const collisionMessage = shellQuote(`备份目录已存在：${backup}`)
  return (
    'set -e; ' +
    `mkdir -p -- ${shellQuote(prepared)}; ` +
    `if unzip -oq ${shellQuote(archive)} -d ${shellQuote(prepared)}; then :; ` +
    `elif python3 -m zipfile -e ${shellQuote(archive)} ${shellQuote(prepared)}; then :; ` +
    `elif python -m zipfile -e ${shellQuote(archive)} ${shellQuote(prepared)}; then :; ` +
    `else rm -rf -- ${shellQuote(prepared)}; exit 1; fi; ` +
    `if [ -e ${shellQuote(backup)} ] || [ -L ${shellQuote(backup)} ]; then ` +
    `echo ${collisionMessage} >&2; rm -rf -- ${shellQuote(prepared)}; exit 73; fi; ` +
    `if [ -e ${shellQuote(target)} ] || [ -L ${shellQuote(target)} ]; then ` +
    `mv -- ${shellQuote(target)} ${shellQuote(backup)}; fi; ` +
    `mv -- ${shellQuote(prepared)} ${shellQuote(target)}`
  )
}

export function buildDeleteCommand(paths) {
  return `rm -rf -- ${paths.map(shellQuote).join(' ')}`
}
