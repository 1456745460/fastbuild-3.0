import crypto from 'node:crypto'
import { LogBuffer } from '../shared/log-buffer.js'
import { BuildDeployService } from './deploy.js'
import { loadProjects, loadMaven, saveProjects } from './store.js'

const HEARTBEAT_MS = 15000
const MAX_QUEUED_BYTES = 1024 * 1024

export class DeployBusyError extends Error {
  constructor() {
    super('已有部署正在进行，请等待完成或先停止当前部署')
    this.statusCode = 409
  }
}

export class DeploySession {
  constructor({ project, maven, onSettled }) {
    this.id = crypto.randomUUID().replaceAll('-', '').slice(0, 16)
    this.projectSnapshot = { ...project }
    this.projectId = project.id
    this.maven = maven
    this.onSettled = onSettled
    this.logs = new LogBuffer((event) => event.data.line)
    this.latest = new Map()
    this.clients = new Set()
    this.seq = 0
    this.status = 'running'
    this.message = ''
    this.artifactBefore = project.selected_artifact || ''
    this.artifactResolver = null
    this.artifactRequest = null
    this.controller = new AbortController()
    this.service = new BuildDeployService({
      log: (line) => this.emit('log', { line }),
      progress: (current, total, phase) => {
        const percent = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0
        const previous = this.latest.get('progress')?.data
        if (previous?.phase === phase && previous.percent === percent && current !== total) return
        this.emit('progress', { current, total, phase, percent })
      },
      selectArtifact: (candidates) => this.requestArtifact(candidates),
      signal: this.controller.signal,
    })
    this.startedAt = new Date().toISOString()
  }

  snapshot() {
    const project = this.projectSnapshot
    return {
      id: this.id,
      status: this.status,
      message: this.message,
      startedAt: this.startedAt,
      project: {
        id: this.projectId,
        name: project.name,
        project_dir: project.project_dir,
        server_ip: project.server_ip,
        server_dir: project.server_dir,
        server_port: project.server_port,
        project_type: project.project_type,
        build_target: project.build_target,
      },
      artifactRequest: this.artifactRequest,
    }
  }

  emit(type, data) {
    this.seq += 1
    const event = { seq: this.seq, type, data }
    if (type === 'log') {
      this.logs.push(event)
    } else {
      // 重连只需最新状态和进度，产物确认、结束后不再重放旧弹窗。
      if (type === 'artifact-resolved' || type === 'done') this.latest.delete('artifact-request')
      this.latest.set(type, event)
    }
    this.broadcast(event)
    return event
  }

  broadcast(event) {
    if (!this.clients.size) return
    const payload =
      `id: ${event.seq}\n` +
      `event: ${event.type}\n` +
      `data: ${JSON.stringify(event.data)}\n\n`
    for (const response of this.clients) {
      try {
        // 慢客户端交给 EventSource 按 Last-Event-ID 续传，避免 socket 无限积压。
        if (response.writableLength > MAX_QUEUED_BYTES) {
          this.clients.delete(response)
          response.end()
          continue
        }
        response.write(payload)
      } catch {
        this.clients.delete(response)
      }
    }
  }

  subscribe(request, response) {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    response.write('retry: 1500\n\n')
    this.clients.add(response)

    const lastEventId = Number(request.headers['last-event-id'] || request.query.lastEventId || 0)
    const replay = [...this.logs.items, ...this.latest.values()].sort((a, b) => a.seq - b.seq)
    for (const event of replay) {
      if (event.seq <= lastEventId) continue
      response.write(
        `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`,
      )
    }

    if (this.status !== 'running') {
      this.clients.delete(response)
      response.end()
      return
    }

    const heartbeat = setInterval(() => {
      try {
        response.write(': ping\n\n')
      } catch {
        /* 连接已断开 */
      }
    }, HEARTBEAT_MS)

    const close = () => {
      clearInterval(heartbeat)
      this.clients.delete(response)
    }
    request.on('close', close)
    response.on('close', close)
  }

  requestArtifact(candidates) {
    if (this.controller.signal.aborted) return Promise.resolve(null)
    return new Promise((resolve) => {
      this.artifactRequest = {
        candidates: candidates.map((candidate) => String(candidate)),
        projectName: this.projectSnapshot.name,
        projectDir: this.projectSnapshot.project_dir,
      }
      this.artifactResolver = (value) => {
        this.artifactResolver = null
        this.artifactRequest = null
        resolve(value)
      }
      this.emit('artifact-request', this.artifactRequest)
    })
  }

  respondArtifact(selectedPath) {
    if (!this.artifactResolver) throw new Error('当前没有等待选择的构建产物')
    const value = selectedPath ? String(selectedPath) : null
    this.artifactResolver(value)
    this.emit('artifact-resolved', { path: value })
    return value
  }

  stop() {
    if (this.status !== 'running') return
    this.message = '正在停止...'
    this.emit('state', { status: 'stopping', message: this.message })
    if (this.artifactResolver) this.artifactResolver(null)
    this.controller.abort()
    this.service.cancel()
  }

  persistArtifact(projectConfig) {
    const nextValue = projectConfig.selected_artifact || ''
    if (nextValue === this.artifactBefore) return
    try {
      const projects = loadProjects()
      const index = projects.findIndex((project) => project.id === this.projectId)
      if (index < 0) return
      projects[index] = { ...projects[index], selected_artifact: nextValue }
      saveProjects(projects)
      this.artifactBefore = nextValue
    } catch {
      /* 持久化失败不影响部署结果 */
    }
  }

  async run() {
    this.emit('state', { status: 'running', message: '' })
    try {
      const config = {
        ...this.projectSnapshot,
        maven_repo: this.projectSnapshot.maven_repo || this.maven.repo_dir || '',
        maven_settings: this.projectSnapshot.maven_settings || this.maven.settings_file || '',
        maven_command: this.projectSnapshot.maven_command || this.maven.mvn_command || '',
      }
      const finalConfig = await this.service.run(config)
      this.persistArtifact(finalConfig)
      if (this.controller.signal.aborted) {
        this.finish('stopped', '部署已停止')
      } else {
        this.finish('success', '部署完成！')
      }
    } catch (error) {
      this.persistArtifact({
        selected_artifact: this.service.lastConfig?.selected_artifact ?? '',
      })
      if (this.controller.signal.aborted) {
        this.finish('stopped', '部署已停止')
      } else {
        this.finish('failed', error.message || String(error))
      }
    }
  }

  finish(status, message) {
    if (this.status !== 'running') return
    if (this.artifactResolver) this.artifactResolver(null)
    this.status = status
    this.message = message
    this.service = null
    this.emit('done', { status, message })
    this.onSettled?.(this)
    for (const response of this.clients) {
      try {
        response.end()
      } catch {
        /* 已关闭 */
      }
    }
    this.clients.clear()
  }
}

export class DeployManager {
  constructor() {
    this.active = null
    this.lastSession = null
  }

  start(projectId) {
    if (this.active && this.active.status === 'running') throw new DeployBusyError()
    const projects = loadProjects()
    const project = projects.find((item) => item.id === projectId)
    if (!project) {
      const error = new Error('项目不存在或已被删除')
      error.statusCode = 404
      throw error
    }
    const session = new DeploySession({
      project,
      maven: loadMaven(),
      onSettled: (settled) => {
        if (this.active === settled) this.active = null
        this.lastSession = settled
      },
    })
    this.active = session
    this.lastSession = session
    session.run()
    return session
  }

  get(sessionId) {
    if (this.active?.id === sessionId) return this.active
    if (this.lastSession?.id === sessionId) return this.lastSession
    return null
  }

  current() {
    return this.active ? this.active.snapshot() : null
  }

  isBusy() {
    return Boolean(this.active && this.active.status === 'running')
  }
}
