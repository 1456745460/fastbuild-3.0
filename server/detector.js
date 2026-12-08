import fs from 'node:fs'
import path from 'node:path'
import { expandHome } from './paths.js'

// 'build' 不再跳过：application-*.yml 也可能在名为 build 的源码目录里。
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.gradle',
  '.idea',
  'target',
  'dist',
])
const MAX_SCAN_DEPTH = 8

export function detectProjectType(projectDir, configuredType = 'auto') {
  const directory = expandHome(projectDir)
  if (configuredType === 'springboot' || configuredType === 'vite') return configuredType
  const has = (name) => fs.existsSync(path.join(directory, name))
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) return 'springboot'
  if (has('package.json')) return 'vite'
  throw new Error('无法识别项目类型，请确认存在 pom.xml、build.gradle 或 package.json')
}

/** 异步扫描：同步递归会卡住整个本地服务（日志/进度/停止按钮都会失去响应）。 */
export async function scanBuildTargets(projectDir, projectType) {
  const actualType = detectProjectType(projectDir, projectType)
  const directory = expandHome(projectDir)
  return actualType === 'springboot'
    ? scanSpringProfiles(directory)
    : scanViteScripts(directory)
}

async function scanSpringProfiles(projectDir) {
  const found = new Set(['default'])
  const pattern = /^application-([^.]+)\.ya?ml$/
  const walk = async (directory, depth) => {
    if (depth > MAX_SCAN_DEPTH) return
    let entries
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await walk(path.join(directory, entry.name), depth + 1)
        continue
      }
      const match = pattern.exec(entry.name)
      if (match) found.add(match[1])
    }
  }
  await walk(projectDir, 0)
  return [...found].sort((a, b) => {
    if (a === 'default') return -1
    if (b === 'default') return 1
    return a.localeCompare(b)
  })
}

async function scanViteScripts(projectDir) {
  const packageJson = path.join(projectDir, 'package.json')
  try {
    const raw = await fs.promises.readFile(packageJson, 'utf8')
    const data = JSON.parse(raw)
    const scripts = data.scripts && typeof data.scripts === 'object' ? Object.keys(data.scripts) : []
    const buildScripts = scripts.filter((name) => name === 'build' || name.startsWith('build:'))
    if (!buildScripts.length) return ['build']
    return buildScripts.sort((a, b) => {
      if (a === 'build') return -1
      if (b === 'build') return 1
      return a.localeCompare(b)
    })
  } catch {
    return ['build']
  }
}
