import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function expandHome(value) {
  if (!value) return value
  if (value === '~') return os.homedir()
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2))
  return value
}

function canUseDirectory(directory) {
  try {
    fs.mkdirSync(directory, { recursive: true })
    const probe = path.join(directory, '.write-test')
    fs.writeFileSync(probe, 'ok', 'utf8')
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

export function resolveAppDir() {
  const configured = (process.env.FASTBUILD_HOME || '').trim()
  if (configured) return path.resolve(expandHome(configured))
  if (process.platform === 'win32') {
    const systemDrive = (process.env.SystemDrive || 'C:').replace(/[\\/]+$/, '')
    const preferred = `${systemDrive}\\FastBuild`
    if (canUseDirectory(preferred)) return preferred
  }
  return path.join(os.homedir(), '.fastbuild')
}

export const APP_DIR = resolveAppDir()
export const PROJECTS_FILE = path.join(APP_DIR, 'projects.json')
export const SERVERS_FILE = path.join(APP_DIR, 'servers.json')
export const MAVEN_FILE = path.join(APP_DIR, 'maven.json')
