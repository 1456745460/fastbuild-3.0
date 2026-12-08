import fs from 'node:fs'
import path from 'node:path'
import { MAVEN_FILE, PROJECTS_FILE, SERVERS_FILE, APP_DIR } from './paths.js'

const PROJECT_FIELDS = [
  'name',
  'project_dir',
  'server_id',
  'server_ip',
  'server_port',
  'username',
  'password',
  'server_dir',
  'startup_command',
  'jdk_path',
  'project_type',
  'build_target',
  'maven_repo',
  'maven_settings',
  'maven_command',
  'selected_artifact',
  'id',
]

const SERVER_FIELDS = ['name', 'server_ip', 'server_port', 'username', 'password', 'id']

// 留空时由部署流程自动探测（~/maven、~/.m2/settings.xml、PATH 中的 mvn）。
export const DEFAULT_MAVEN = {
  repo_dir: '',
  settings_file: '',
  mvn_command: '',
}

function readJsonFile(file, fallback) {
  if (!fs.existsSync(file)) return fallback
  const raw = fs.readFileSync(file, 'utf8')
  if (!raw.trim()) return fallback
  return JSON.parse(raw)
}

function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(temporary, file)
}

function pick(source, fields) {
  const result = {}
  for (const field of fields) {
    if (source && Object.prototype.hasOwnProperty.call(source, field)) result[field] = source[field]
  }
  return result
}

export function generateId() {
  return String(Date.now())
}

function toPort(value, fallback = 22) {
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function normalizeProject(item) {
  const source = pick(item || {}, PROJECT_FIELDS)
  const project = {
    name: '',
    project_dir: '',
    server_id: '',
    server_ip: '',
    server_port: 22,
    username: '',
    password: '',
    server_dir: '.',
    startup_command: '',
    jdk_path: '',
    project_type: 'auto',
    build_target: '',
    maven_repo: '',
    maven_settings: '',
    maven_command: '',
    selected_artifact: '',
    id: '',
    ...source,
  }
  if (item && Object.prototype.hasOwnProperty.call(item, 'startup_dir') && !project.startup_command) {
    project.startup_command = item.startup_dir || ''
  }
  project.name = String(project.name || '')
  project.project_dir = String(project.project_dir || '')
  project.server_id = String(project.server_id || '')
  project.server_ip = String(project.server_ip || '')
  project.username = String(project.username || '')
  project.password = String(project.password || '')
  project.server_dir = String(project.server_dir ?? '.')
  // 启动命令直通远端 shell：只允许单行，避免意外注入多行脚本。
  project.startup_command = String(project.startup_command || '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 500)
  project.jdk_path = String(project.jdk_path || '')
  project.project_type = ['auto', 'springboot', 'vite'].includes(project.project_type)
    ? project.project_type
    : 'auto'
  project.build_target = String(project.build_target || '')
  project.maven_repo = String(project.maven_repo || '')
  project.maven_settings = String(project.maven_settings || '')
  project.maven_command = String(project.maven_command || '')
  project.selected_artifact = String(project.selected_artifact || '')
  project.server_port = toPort(project.server_port)
  project.id = project.id ? String(project.id) : generateId()
  return project
}

export function normalizeServer(item) {
  const server = { name: '', server_ip: '', server_port: 22, username: '', password: '', id: '', ...pick(item || {}, SERVER_FIELDS) }
  server.name = String(server.name || '')
  server.server_ip = String(server.server_ip || '')
  server.username = String(server.username || '')
  server.password = String(server.password || '')
  server.server_port = toPort(server.server_port)
  server.id = server.id ? String(server.id) : generateId()
  return server
}

export function loadProjects() {
  const data = readJsonFile(PROJECTS_FILE, [])
  if (!Array.isArray(data)) return []
  return data.map(normalizeProject)
}

export function saveProjects(projects) {
  writeJsonFile(PROJECTS_FILE, projects.map(normalizeProject))
}

export function loadServers() {
  const data = readJsonFile(SERVERS_FILE, [])
  if (!Array.isArray(data)) return []
  return data.map(normalizeServer)
}

export function saveServers(servers) {
  writeJsonFile(SERVERS_FILE, servers.map(normalizeServer))
}

export function loadMaven() {
  if (!fs.existsSync(MAVEN_FILE)) return { ...DEFAULT_MAVEN }
  try {
    const data = readJsonFile(MAVEN_FILE, {})
    // 尊重用户保存的空值（空 = 交给自动探测），不再把默认值回填到界面上。
    return {
      repo_dir: String(data.repo_dir || ''),
      settings_file: String(data.settings_file || ''),
      mvn_command: String(data.mvn_command || ''),
    }
  } catch {
    return { ...DEFAULT_MAVEN }
  }
}

export function saveMaven(config) {
  writeJsonFile(MAVEN_FILE, {
    repo_dir: config.repo_dir || '',
    settings_file: config.settings_file || '',
    mvn_command: config.mvn_command || '',
  })
}

export function appDir() {
  return APP_DIR
}
