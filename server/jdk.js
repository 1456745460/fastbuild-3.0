import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expandHome } from './paths.js'

const SYSTEM_SHIM_DIRS = new Set(['/usr/bin', '/usr/local/bin', '/bin'])

function commonDirs() {
  const dirs = [
    '/Library/Java/JavaVirtualMachines',
    path.join(os.homedir(), '.sdkman', 'candidates', 'java'),
    path.join(os.homedir(), '.jdks'),
  ]
  if (process.platform === 'win32') {
    for (const name of ['ProgramFiles', 'ProgramFiles(x86)']) {
      const base = (process.env[name] || '').trim()
      if (base) dirs.push(path.join(base, 'Java'))
    }
    dirs.push(path.join(os.homedir(), '.jdks'), path.join(os.homedir(), 'scoop', 'apps'))
  }
  return dirs
}

function normalizeHome(home) {
  const contentsHome = path.join(home, 'Contents', 'Home')
  return fs.existsSync(contentsHome) ? contentsHome : home
}

function isJdkHome(home) {
  return ['java', 'java.exe'].some((name) => fs.existsSync(path.join(home, 'bin', name)))
}

function addCandidate(results, home) {
  const normalized = normalizeHome(home)
  if (isJdkHome(normalized)) results.add(normalized)
  if (process.platform === 'win32') {
    for (const name of ['current', path.join('Contents', 'Home')]) {
      const nested = normalizeHome(path.join(normalized, name))
      if (isJdkHome(nested)) results.add(nested)
    }
  }
}

export function whichJava() {
  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const names = process.platform === 'win32' ? ['java.exe', 'java.cmd', 'java.bat'] : ['java']
  for (const directory of pathEntries) {
    for (const name of names) {
      const candidate = path.join(directory, name)
      try {
        const stat = fs.statSync(candidate)
        if (!stat.isFile()) continue
        if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      } catch {
        /* 继续找 */
      }
    }
  }
  return null
}

function systemJavaHomes() {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      resolve([])
      return
    }
    execFile(
      '/usr/libexec/java_home',
      ['-V'],
      { encoding: 'utf8', timeout: 5000 },
      (_error, _stdout, stderr) => {
      const homes = []
      for (const line of String(stderr || '').split('\n')) {
        if (!line.includes('/Contents/Home')) continue
        const parts = line.trim().split(/\s+/)
        const candidate = parts[parts.length - 1]
        if (candidate) homes.push(candidate)
      }
      resolve(homes)
      },
    )
  })
}

export async function scanJdk(onProgress) {
  const results = new Set()
  const candidates = []
  for (const baseDir of commonDirs()) {
    if (!fs.existsSync(baseDir)) continue
    try {
      const entries = await fs.promises.readdir(baseDir)
      for (const entry of entries) candidates.push(path.join(baseDir, entry))
    } catch {
      /* 目录不可读 */
    }
  }

  const total = Math.max(3 + candidates.length, 1)
  let completed = 0
  const advance = (message) => {
    completed += 1
    onProgress?.({ current: completed, total, message })
  }

  const javaHome = (process.env.JAVA_HOME || '').trim()
  if (javaHome) addCandidate(results, expandHome(javaHome))
  advance('检查 JAVA_HOME')

  const javaCommand = whichJava()
  if (javaCommand) {
    let javaPath = javaCommand
    try {
      javaPath = fs.realpathSync(javaCommand)
    } catch {
      /* 保留原路径 */
    }
    if (!SYSTEM_SHIM_DIRS.has(path.dirname(javaPath))) {
      addCandidate(results, path.dirname(path.dirname(javaPath)))
    }
  }
  advance('检查 PATH 中的 Java')

  for (const child of candidates) {
    addCandidate(results, child)
    advance(`扫描 ${path.basename(child)}`)
  }

  for (const home of await systemJavaHomes()) addCandidate(results, home)
  advance('读取系统 JDK 列表')

  return [...results].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}
