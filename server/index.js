import { timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { APP_VERSION } from '../shared/app-info.js'
import { deleteBackups, listBackups } from './backup.js'
import { DeployManager } from './deploy-manager.js'
import { scanBuildTargets } from './detector.js'
import { isProductionName } from './env-guard.js'
import { scanJdk } from './jdk.js'
import { pickDirectory, pickFile } from './pick.js'
import { resolveRemoteDir } from './remote-dir.js'
import { closeQuietly, connectServer, TEST_CONNECT_TIMEOUT_MS } from './ssh.js'
import {
  appDir,
  generateId,
  loadMaven,
  loadProjects,
  loadServers,
  normalizeProject,
  normalizeServer,
  saveMaven,
  saveProjects,
  saveServers,
} from './store.js'

// 原生 Node 使用 import.meta.url；esbuild/SEA 打包为 CJS 时退回 __dirname。
const moduleDir =
  typeof __dirname === 'string' ? __dirname : path.dirname(fileURLToPath(import.meta.url))
const DIST_DIR = path.resolve(moduleDir, '..', 'dist')
const manager = new DeployManager()
let pendingOperations = 0

// ── 本机访问边界 ─────────────────────────────────────────
// 服务只该被本机前端使用：任何网页都能向 127.0.0.1 发请求，因此必须显式拒绝
// 非回环 Host（DNS rebinding）与未知 Origin（跨站网页）。
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
// Tauri 页面（macOS 的 tauri://localhost、Windows 的 http://tauri.localhost）同样放行。
const ALLOWED_ORIGIN_HOSTS = new Set([...LOOPBACK_HOSTS, 'tauri.localhost'])

function readRuntimeToken() {
  const index = process.argv.indexOf('--token')
  if (index >= 0 && process.argv[index + 1]) return String(process.argv[index + 1])
  return String(process.env.FASTBUILD_TOKEN || '')
}

// Tauri 每次启动生成随机 token 并只通过 argv 交给自己的 sidecar，
// 其它进程无法预知，因此占用 47821 的冒充者拿不到带 token 的请求。
const RUNTIME_TOKEN = readRuntimeToken()

function hostnameOf(hostHeader) {
  if (!hostHeader) return ''
  const value = String(hostHeader).trim().toLowerCase()
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1)
  return value.split(':')[0]
}

/** 只允许回环地址与 Tauri 自定义协议页面的 Origin；普通域名一律视为跨站。 */
function originHostOf(origin) {
  try {
    return new URL(String(origin)).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function tokenMatches(provided) {
  if (!RUNTIME_TOKEN) return true
  if (!provided) return false
  const left = Buffer.from(String(provided))
  const right = Buffer.from(RUNTIME_TOKEN)
  return left.length === right.length && timingSafeEqual(left, right)
}

function localGuard(request, response, next) {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  if (!LOOPBACK_HOSTS.has(hostnameOf(request.headers.host))) {
    response.status(403).json({ error: 'FastBuild 只接受来自本机回环地址的请求' })
    return
  }
  const origin = request.headers.origin ? String(request.headers.origin).toLowerCase() : ''
  if (origin && !ALLOWED_ORIGIN_HOSTS.has(originHostOf(origin))) {
    response.status(403).json({ error: '未授权的请求来源' })
    return
  }
  // 无 Origin 的请求只应来自同源页面或本机脚本；跨站子资源/表单一律拒绝。
  const site = request.headers['sec-fetch-site']
  if (!origin && site && site !== 'same-origin' && site !== 'none' && site !== 'same-site') {
    response.status(403).json({ error: '拒绝跨站请求' })
    return
  }
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Last-Event-ID, X-FastBuild-Token',
    )
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    response.setHeader('Access-Control-Max-Age', '600')
    response.setHeader('Vary', 'Origin')
  }
  if (request.method === 'OPTIONS') {
    response.status(204).end()
    return
  }
  next()
}

function localTokenGuard(request, response, next) {
  if (!RUNTIME_TOKEN) {
    next()
    return
  }
  // EventSource 无法设置自定义头，SSE 允许用 query 传同一个 token。
  const provided = request.headers['x-fastbuild-token'] || request.query.token
  if (!tokenMatches(provided)) {
    response.status(401).json({ error: '本地服务需要授权：请从 FastBuild 应用内访问' })
    return
  }
  next()
}

function httpError(status, message) {
  const error = new Error(message)
  error.statusCode = status
  return error
}

function uniqueId(items) {
  let id = generateId()
  while (items.some((item) => item.id === id)) id = String(Number(id) + 1)
  return id
}

function asyncRoute(handler) {
  return async (request, response, next) => {
    pendingOperations++
    try {
      await handler(request, response, next)
    } catch (error) {
      next(error)
    } finally {
      pendingOperations--
    }
  }
}

function findProject(projectId) {
  const projects = loadProjects()
  const project = projects.find((item) => item.id === String(projectId))
  if (!project) throw httpError(404, '项目不存在或已被删除')
  return { projects, project }
}

function decorateProjects(projects) {
  return projects.map((project) => ({
    ...project,
    is_production: isProductionName(project.name),
  }))
}

// 接口层必须自己校验必填项：不能只靠前端表单。
function assertProjectPayload(project) {
  const missing = []
  if (!String(project.name || '').trim()) missing.push('项目名称')
  if (!String(project.project_dir || '').trim()) missing.push('项目目录')
  if (!String(project.server_ip || '').trim()) missing.push('服务器 IP')
  if (!String(project.server_dir || '').trim()) missing.push('服务器目录')
  if (missing.length) throw httpError(400, `请先填写：${missing.join('、')}`)
  // 相对路径先允许保存（历史数据），部署时再要求改绝对路径；绝对路径必须能定位到具体目录。
  const remoteDir = String(project.server_dir || '').trim()
  if (remoteDir.startsWith('/')) {
    try {
      resolveRemoteDir(remoteDir)
    } catch (error) {
      throw httpError(400, error.message)
    }
  }
}

function appendLogLine(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

const app = express()
app.disable('x-powered-by')
app.use(localGuard)
app.use(localTokenGuard)
app.use(express.json({ limit: '1mb' }))

app.get('/api/health', (_request, response) => {
  response.json({
    ok: true,
    app: 'fastbuild',
    version: APP_VERSION,
    authorizationRequired: Boolean(RUNTIME_TOKEN),
    idle: pendingOperations === 0 && !manager.isBusy() && !manager.lastSession?.clients.size,
  })
})

// ── 项目集 ────────────────────────────────────────────────
app.get('/api/projects', (_request, response) => {
  response.json({ projects: decorateProjects(loadProjects()) })
})

app.post('/api/projects', (request, response) => {
  const projects = loadProjects()
  const project = normalizeProject({ ...request.body, id: uniqueId(projects) })
  assertProjectPayload(project)
  projects.push(project)
  saveProjects(projects)
  response.status(201).json({ project: decorateProjects([project])[0], projects: decorateProjects(projects) })
})

app.put('/api/projects/:id', (request, response) => {
  const { projects, project } = findProject(request.params.id)
  const merged = normalizeProject({ ...project, ...request.body, id: project.id })
  assertProjectPayload(merged)
  const index = projects.findIndex((item) => item.id === project.id)
  projects[index] = merged
  saveProjects(projects)
  response.json({ project: decorateProjects([merged])[0], projects: decorateProjects(projects) })
})

app.delete('/api/projects/:id', (request, response) => {
  const { projects, project } = findProject(request.params.id)
  const remaining = projects.filter((item) => item.id !== project.id)
  saveProjects(remaining)
  response.json({ projects: decorateProjects(remaining) })
})

app.post('/api/projects/reorder', (request, response) => {
  const ids = Array.isArray(request.body?.ids) ? request.body.ids.map((id) => String(id)) : null
  if (!ids) throw httpError(400, 'ids 必须是项目 id 数组')
  const projects = loadProjects()
  const byId = new Map(projects.map((project) => [project.id, project]))
  const unique = new Set(ids)
  if (unique.size !== ids.length || ids.length !== projects.length || ids.some((id) => !byId.has(id))) {
    throw httpError(400, '排序列表必须包含全部项目且不能重复')
  }
  const reordered = ids.map((id) => byId.get(id))
  saveProjects(reordered)
  response.json({ projects: decorateProjects(reordered) })
})

app.post(
  '/api/projects/scan-targets',
  asyncRoute(async (request, response) => {
    const projectDir = String(request.body?.projectDir || '').trim()
    const projectType = String(request.body?.projectType || 'auto')
    if (!projectDir) throw httpError(400, '请先填写项目目录')
    let targets
    try {
      targets = await scanBuildTargets(projectDir, projectType)
    } catch (error) {
      throw httpError(400, error.message)
    }
    response.json({ targets })
  }),
)

app.get(
  '/api/projects/:id/backups',
  asyncRoute(async (request, response) => {
    const { project } = findProject(request.params.id)
    const result = await listBackups(project)
    response.json(result)
  }),
)

app.post(
  '/api/projects/:id/backups/delete',
  asyncRoute(async (request, response) => {
    const { project } = findProject(request.params.id)
    const names = Array.isArray(request.body?.names) ? request.body.names : []
    const deleted = await deleteBackups(project, names)
    response.json({ deleted })
  }),
)

// ── 本机文件选择 ──────────────────────────────────────────
app.post(
  '/api/fs/pick-directory',
  asyncRoute(async (request, response) => {
    const prompt = String(request.body?.prompt || '选择目录').slice(0, 200)
    response.json(await pickDirectory(prompt))
  }),
)

app.post(
  '/api/fs/pick-file',
  asyncRoute(async (request, response) => {
    const prompt = String(request.body?.prompt || '选择文件').slice(0, 200)
    const filters = Array.isArray(request.body?.filters)
      ? request.body.filters.map((item) => String(item).replace(/[^\w-]/g, '')).filter(Boolean).slice(0, 5)
      : []
    response.json(await pickFile(prompt, filters))
  }),
)

// ── 服务器 ────────────────────────────────────────────────
app.get('/api/servers', (_request, response) => {
  response.json({ servers: loadServers() })
})

app.post('/api/servers', (request, response) => {
  const servers = loadServers()
  const server = normalizeServer({ ...request.body, id: uniqueId(servers) })
  servers.push(server)
  saveServers(servers)
  response.status(201).json({ server, servers })
})

app.put('/api/servers/:id', (request, response) => {
  const servers = loadServers()
  const current = servers.find((item) => item.id === String(request.params.id))
  if (!current) throw httpError(404, '服务器不存在或已被删除')
  const server = normalizeServer({ ...current, ...request.body, id: current.id })
  const index = servers.findIndex((item) => item.id === current.id)
  servers[index] = server
  saveServers(servers)
  response.json({ server, servers })
})

app.delete('/api/servers/:id', (request, response) => {
  const servers = loadServers()
  const remaining = servers.filter((item) => item.id !== String(request.params.id))
  saveServers(remaining)
  response.json({ servers: remaining })
})

app.post(
  '/api/servers/test',
  asyncRoute(async (request, response) => {
    const candidate = normalizeServer({ ...request.body, id: 'test' })
    if (!candidate.server_ip || !candidate.username) {
      response.json({ ok: false, message: '请先填写 IP 地址和用户名' })
      return
    }
    let client
    try {
      client = await connectServer(candidate, { timeout: TEST_CONNECT_TIMEOUT_MS })
      response.json({ ok: true, message: '连接成功！' })
    } catch (error) {
      response.json({ ok: false, message: error.message || String(error) })
    } finally {
      closeQuietly(client)
    }
  }),
)

// ── Maven ─────────────────────────────────────────────────
app.get('/api/maven', (_request, response) => {
  response.json({ maven: loadMaven() })
})

app.put('/api/maven', (request, response) => {
  saveMaven({
    repo_dir: String(request.body?.repo_dir || '').trim(),
    settings_file: String(request.body?.settings_file || '').trim(),
    mvn_command: String(request.body?.mvn_command || '').trim(),
  })
  response.json({ maven: loadMaven() })
})

// ── JDK ───────────────────────────────────────────────────
app.get('/api/jdk/scan', async (request, response) => {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  pendingOperations++
  let closed = false
  request.on('close', () => {
    closed = true
  })
  const heartbeat = setInterval(() => {
    if (!closed) response.write(': ping\n\n')
  }, 15000)
  try {
    const jdkList = await scanJdk((progress) => {
      if (!closed) appendLogLine(response, 'progress', progress)
    })
    if (!closed) appendLogLine(response, 'result', { jdkList })
  } catch (error) {
    if (!closed) appendLogLine(response, 'error', { message: error.message || String(error) })
  } finally {
    pendingOperations--
    clearInterval(heartbeat)
    response.end()
  }
})

// ── 部署 ──────────────────────────────────────────────────
app.get('/api/deploys/active', (_request, response) => {
  response.json({ session: manager.current(), busy: manager.isBusy() })
})

app.post('/api/deploys', (request, response) => {
  const projectId = String(request.body?.projectId || '')
  if (!projectId) throw httpError(400, '缺少项目 id')
  const project = loadProjects().find((item) => item.id === projectId)
  if (!project) throw httpError(404, '项目不存在或已被删除')
  // 生产确认不能只靠前端弹窗：接口层也要求明确意图。
  if (isProductionName(project.name) && request.body?.confirmProduction !== true) {
    throw httpError(428, `项目「${project.name}」看起来是生产环境，请在界面上确认后再部署`)
  }
  const session = manager.start(projectId)
  response.status(201).json({ session: session.snapshot() })
})

app.get('/api/deploys/:id', (request, response) => {
  const session = manager.get(request.params.id)
  if (!session) throw httpError(404, '部署会话不存在或已过期')
  response.json({ session: session.snapshot() })
})

app.get('/api/deploys/:id/events', (request, response) => {
  const session = manager.get(request.params.id)
  if (!session) throw httpError(404, '部署会话不存在或已过期')
  session.subscribe(request, response)
})

app.post('/api/deploys/:id/artifact', (request, response) => {
  const session = manager.get(request.params.id)
  if (!session) throw httpError(404, '部署会话不存在或已过期')
  const selected = session.respondArtifact(request.body?.path || null)
  response.json({ path: selected })
})

app.post('/api/deploys/:id/stop', (request, response) => {
  const session = manager.get(request.params.id)
  if (!session) throw httpError(404, '部署会话不存在或已过期')
  session.stop()
  response.json({ session: session.snapshot() })
})

// ── 前端静态资源 ──────────────────────────────────────────
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR, { index: false, maxAge: '1h' }))
  app.get(/^\/(?!api(\/|$)).*/, (_request, response) => {
    response.sendFile(path.join(DIST_DIR, 'index.html'))
  })
} else {
  app.get('/', (_request, response) => {
    response
      .type('text/plain; charset=utf-8')
      .send('前端尚未构建。开发模式请访问 http://127.0.0.1:5173，或先运行 npm run build。')
  })
}

app.use('/api', (_request, response) => {
  response.status(404).json({ error: '接口不存在' })
})

app.use((error, _request, response, _next) => {
  const status = Number(error.statusCode) >= 400 ? Number(error.statusCode) : 500
  if (status >= 500) {
    // 内部错误只进日志，不回显堆栈/路径等细节。
    console.error('[fastbuild]', error)
    response.status(status).json({ error: '本地服务处理请求失败，请查看服务日志' })
    return
  }
  response.status(status).json({ error: error.message || '请求无法处理' })
})

function parsePort() {
  const normalize = (value) => {
    const parsed = Number.parseInt(value, 10)
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null
  }
  const index = process.argv.indexOf('--port')
  if (index >= 0) {
    const fromArg = normalize(process.argv[index + 1])
    if (fromArg === null) throw new Error(`无效的 --port 参数：${process.argv[index + 1]}`)
    return fromArg
  }
  return normalize(process.env.PORT) ?? 47821
}

const port = parsePort()
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`[fastbuild] 服务已启动：http://127.0.0.1:${port}`)
  console.log(`[fastbuild] 数据目录：${appDir()}`)
})

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[fastbuild] 端口 ${port} 已被占用，请关闭占用它的程序或换一个端口后重试。`)
  } else {
    console.error('[fastbuild] 本地服务启动失败：', error)
  }
  process.exit(1)
})

const isSidecar = process.argv.includes('--sidecar') || process.env.FASTBUILD_SIDECAR === '1'
if (isSidecar) {
  const shutdown = () => {
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 1200)
  }
  process.stdin.resume()
  process.stdin.on('end', shutdown)
  process.stdin.on('close', shutdown)
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

function shutdownFromSignal() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1200)
}
process.on('SIGTERM', () => {
  if (!isSidecar) shutdownFromSignal()
})
process.on('SIGINT', () => {
  if (!isSidecar) shutdownFromSignal()
})
