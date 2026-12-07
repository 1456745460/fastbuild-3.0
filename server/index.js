import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { deleteBackups, listBackups } from './backup.js'
import { DeployManager } from './deploy-manager.js'
import { scanBuildTargets } from './detector.js'
import { isProductionName } from './env-guard.js'
import { scanJdk } from './jdk.js'
import { pickDirectory, pickFile } from './pick.js'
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
  return (request, response, next) => {
    Promise.resolve(handler(request, response, next)).catch(next)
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

function appendLogLine(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

const app = express()
app.disable('x-powered-by')
app.use((request, response, next) => {
  response.setHeader('Access-Control-Allow-Origin', request.headers.origin || '*')
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Last-Event-ID')
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  response.setHeader('Vary', 'Origin')
  if (request.method === 'OPTIONS') {
    response.status(204).end()
    return
  }
  next()
})
app.use(express.json({ limit: '1mb' }))

app.get('/api/health', (_request, response) => {
  response.json({ ok: true, version: '3.0.0', appDir: appDir() })
})

// ── 项目集 ────────────────────────────────────────────────
app.get('/api/projects', (_request, response) => {
  response.json({ projects: decorateProjects(loadProjects()) })
})

app.post('/api/projects', (request, response) => {
  const projects = loadProjects()
  const project = normalizeProject({ ...request.body, id: uniqueId(projects) })
  projects.push(project)
  saveProjects(projects)
  response.status(201).json({ project: decorateProjects([project])[0], projects: decorateProjects(projects) })
})

app.put('/api/projects/:id', (request, response) => {
  const { projects, project } = findProject(request.params.id)
  const merged = normalizeProject({ ...project, ...request.body, id: project.id })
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

app.post('/api/projects/scan-targets', (request, response) => {
  const projectDir = String(request.body?.projectDir || '').trim()
  const projectType = String(request.body?.projectType || 'auto')
  if (!projectDir) throw httpError(400, '请先填写项目目录')
  let targets
  try {
    targets = scanBuildTargets(projectDir, projectType)
  } catch (error) {
    throw httpError(400, error.message)
  }
  response.json({ targets })
})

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
  app.get(/^\/(?!api\/).*/, (_request, response) => {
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
  if (status >= 500) console.error('[fastbuild]', error)
  response.status(status).json({ error: error.message || '服务器内部错误' })
})

function parsePort() {
  const index = process.argv.indexOf('--port')
  if (index >= 0 && process.argv[index + 1]) return Number(process.argv[index + 1])
  const fromEnv = Number(process.env.PORT)
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 47821
}

const port = parsePort()
const server = app.listen(port, '127.0.0.1', () => {
  console.log(`[fastbuild] 服务已启动：http://127.0.0.1:${port}`)
  console.log(`[fastbuild] 数据目录：${appDir()}`)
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
