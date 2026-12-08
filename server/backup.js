/** 远程备份的识别、列举与清理（与部署流程共用同一套命名规则）。 */
import posixpath from 'node:path/posix'
import { detectProjectType } from './detector.js'
import { resolveRemoteDir } from './remote-dir.js'
import { buildDeleteCommand } from './shell.js'
import { CONNECT_TIMEOUT_MS, closeQuietly, connectServer, execRemote, openSftp, sftpReaddir } from './ssh.js'

// 新备份名精确到秒（14 位），旧的分钟级备份（12 位）仍需可见、可删。
export const BACKUP_TIMESTAMP_PATTERN = /\.bak_(\d{12}|\d{14})$/
const ANY_BACKUP_PATTERN = /^[^/]+\.bak_(\d{12}|\d{14})$/

function scopeError(message) {
  const error = new Error(message)
  error.statusCode = 400
  return error
}

export function parseBackupTimestamp(name) {
  const match = BACKUP_TIMESTAMP_PATTERN.exec(String(name))
  if (!match) return null
  const digits = match[1]
  const year = Number(digits.slice(0, 4))
  const month = Number(digits.slice(4, 6))
  const day = Number(digits.slice(6, 8))
  const hour = Number(digits.slice(8, 10))
  const minute = Number(digits.slice(10, 12))
  const second = digits.length === 14 ? Number(digits.slice(12, 14)) : 0
  const date = new Date(year, month - 1, day, hour, minute, second, 0)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null
  }
  return date
}

export function formatBackupTime(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function resolveBackupScope(config, projectType) {
  // 与部署共用同一个目录规则：部署能用的目录，备份浏览/删除才能用。
  const remoteDir = resolveRemoteDir(config.server_dir)

  if (projectType === 'vite') {
    const parentDir = posixpath.dirname(remoteDir) || '.'
    return { directory: parentDir, targetName: posixpath.basename(remoteDir), kind: 'dir', relaxed: false }
  }
  const artifactName = posixpath.basename(String(config.selected_artifact || '').trim().replaceAll('\\', '/'))
  return {
    directory: remoteDir,
    targetName: artifactName,
    kind: 'file',
    relaxed: !artifactName,
  }
}

export function backupScopeMatches(scope, name, isDirectory) {
  if (!name || name.includes('/') || ['.', '..'].includes(name)) return false
  if ((scope.kind === 'dir') !== Boolean(isDirectory)) return false
  if (!parseBackupTimestamp(name)) return false
  if (scope.relaxed) return ANY_BACKUP_PATTERN.test(name)
  const prefix = `${scope.targetName}.bak_`
  return name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length))
}

export function describeBackupScope(scope) {
  const base = scope.relaxed ? '<备份名>' : scope.targetName
  return posixpath.join(scope.directory, `${base}.bak_时间戳`)
}

export function buildDeletePlan(scope, names) {
  const paths = []
  for (const name of names) {
    if (!backupScopeMatches(scope, name, scope.kind === 'dir')) {
      throw scopeError(`备份名不合法，已停止删除：${name}`)
    }
    paths.push(posixpath.join(scope.directory, name))
  }
  return paths
}

export function detectConfiguredProjectType(config) {
  return detectProjectType(config.project_dir, config.project_type)
}

function connectionError(error) {
  const wrapped = new Error(`连接服务器失败：${error.message || error}`)
  wrapped.statusCode = 502
  return wrapped
}

async function connectForBackup(config, signal) {
  if (!config.server_ip || !config.username) throw scopeError('项目未配置服务器，无法读取备份')
  if (signal?.aborted) throw new Error('已取消')
  try {
    return await connectServer(config, { timeout: CONNECT_TIMEOUT_MS })
  } catch (error) {
    throw connectionError(error)
  }
}

async function measureDirectories(client, scope, names) {
  if (!names.length) return {}
  const sizes = {}
  const batchSize = 50
  const quoteName = (name) => `'./${String(name).replaceAll("'", `'\\''`)}'`
  for (let index = 0; index < names.length; index += batchSize) {
    const batch = names.slice(index, index + batchSize)
    const command = `cd '${scope.directory.replaceAll("'", `'\\''`)}' && du -sk ${batch.map(quoteName).join(' ')}`
    let result
    try {
      result = await execRemote(client, command)
    } catch {
      continue
    }
    if (result.code !== 0) continue

    for (const line of result.stdout.split('\n')) {
      const parts = line.split('\t')
      if (parts.length !== 2) continue
      let name = parts[1].trim()
      if (name.startsWith('./')) name = name.slice(2)
      if (!/^\d+$/.test(parts[0].trim())) continue
      sizes[name] = Number(parts[0].trim()) * 1024
    }
  }
  return sizes
}

export async function listBackups(config, signal) {
  const projectType = detectConfiguredProjectType(config)
  const scope = resolveBackupScope(config, projectType)
  const client = await connectForBackup(config, signal)
  try {
    const sftp = await openSftp(client)
    let entries
    try {
      const attributes = await sftpReaddir(sftp, scope.directory)
      entries = []
      for (const attribute of attributes) {
        if (signal?.aborted) throw new Error('已取消')
        const isDirectory = typeof attribute.attrs?.isDirectory === 'function'
          ? attribute.attrs.isDirectory()
          : (attribute.attrs?.mode & 0o170000) === 0o040000
        if (!backupScopeMatches(scope, attribute.filename, isDirectory)) continue
        const nameTime = parseBackupTimestamp(attribute.filename)
        if (!nameTime) continue
        // 用远端文件的 mtime 展示时间：文件名里的时间戳是按服务器时区生成的。
        const mtimeSeconds = Number(attribute.attrs?.mtime || 0)
        const createdAt = mtimeSeconds > 0 ? new Date(mtimeSeconds * 1000) : nameTime
        if (Number.isNaN(createdAt.getTime())) continue
        entries.push({
          name: attribute.filename,
          path: posixpath.join(scope.directory, attribute.filename),
          size_bytes: isDirectory ? null : Number(attribute.attrs?.size || 0),
          created_at: createdAt.toISOString(),
          time_text: formatBackupTime(createdAt),
        })
      }
    } catch (error) {
      if (error.message === '已取消') throw error
      throw new Error(`读取备份目录失败（${scope.directory}）：${error.message}`)
    } finally {
      closeQuietly(sftp)
    }

    if (scope.kind === 'dir' && entries.length) {
      const sizes = await measureDirectories(client, scope, entries.map((entry) => entry.name))
      entries = entries.map((entry) => ({ ...entry, size_bytes: sizes[entry.name] ?? null }))
    }
    entries.sort((a, b) => {
      const left = `${a.created_at}-${a.name}`
      const right = `${b.created_at}-${b.name}`
      return left < right ? 1 : left > right ? -1 : 0
    })
    return {
      entries,
      scope: {
        directory: scope.directory,
        targetName: scope.targetName,
        kind: scope.kind,
        relaxed: scope.relaxed,
        description: describeBackupScope(scope),
      },
    }
  } finally {
    closeQuietly(client)
  }
}

export async function deleteBackups(config, names, signal) {
  const projectType = detectConfiguredProjectType(config)
  const scope = resolveBackupScope(config, projectType)
  if (!Array.isArray(names) || !names.length) throw scopeError('没有需要删除的备份')
  const paths = buildDeletePlan(scope, names)
  if (signal?.aborted) throw new Error('已取消')
  const client = await connectForBackup(config, signal)
  try {
    const result = await execRemote(client, buildDeleteCommand(paths), { signal })
    if (result.code !== 0) {
      const detail = result.stderr.trim() || `退出码 ${result.code}`
      throw new Error(`删除备份失败：${detail}`)
    }
    return paths.length
  } finally {
    closeQuietly(client)
  }
}
