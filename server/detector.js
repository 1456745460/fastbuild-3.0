import fs from 'node:fs'
import path from 'node:path'
import { expandHome } from './paths.js'

const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', 'target', 'dist', 'build'])

export function detectProjectType(projectDir, configuredType = 'auto') {
  const directory = expandHome(projectDir)
  if (configuredType === 'springboot' || configuredType === 'vite') return configuredType
  const has = (name) => fs.existsSync(path.join(directory, name))
  if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) return 'springboot'
  if (has('package.json')) return 'vite'
  throw new Error('无法识别项目类型，请确认存在 pom.xml、build.gradle 或 package.json')
}

export function scanBuildTargets(projectDir, projectType) {
  const actualType = detectProjectType(projectDir, projectType)
  return actualType === 'springboot'
    ? scanSpringProfiles(expandHome(projectDir))
    : scanViteScripts(expandHome(projectDir))
}

function scanSpringProfiles(projectDir) {
  const found = new Set(['default'])
  const pattern = /^application-([^.]+)\.ya?ml$/
  const walk = (directory) => {
    let entries
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        walk(path.join(directory, entry.name))
        continue
      }
      const match = pattern.exec(entry.name)
      if (match) found.add(match[1])
    }
  }
  walk(projectDir)
  return [...found].sort((a, b) => {
    if (a === 'default') return -1
    if (b === 'default') return 1
    return a.localeCompare(b)
  })
}

function scanViteScripts(projectDir) {
  const packageJson = path.join(projectDir, 'package.json')
  if (!fs.existsSync(packageJson)) return ['build']
  try {
    const data = JSON.parse(fs.readFileSync(packageJson, 'utf8'))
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
