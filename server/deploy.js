import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import archiver from 'archiver'
import { detectProjectType } from './detector.js'
import { expandHome } from './paths.js'
import { resolveRemoteDir } from './remote-dir.js'
import {
  buildSpringbootPublishCommand,
  buildStaleUploadCleanup,
  buildVitePublishCommand,
  shellQuote,
} from './shell.js'
import { closeQuietly, connectServer, execRemote, openSftp, uploadFile } from './ssh.js'

const posix = path.posix

// 启动命令若是常驻进程，远端 exec 不会自己结束：到点断开输出并按启动成功处理。
const STARTUP_COMMAND_TIMEOUT_MS = 60000

export class ArtifactSelectionRequired extends Error {
  constructor(candidates) {
    super('检测到多个 Spring Boot jar，请选择需要上传的产物')
    this.candidates = candidates
  }
}

function backupTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function findInPath(command) {
  const extensions = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const directory of (process.env.PATH || '').split(path.delimiter)) {
    if (!directory) continue
    for (const extension of extensions) {
      const candidate = path.join(directory, `${command}${extension}`)
      try {
        if (!fs.statSync(candidate).isFile()) continue
        if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK)
        return candidate
      } catch {
        /* 继续找 */
      }
    }
  }
  return null
}

function defaultMavenCandidates() {
  const candidates = [
    '/opt/homebrew/bin/mvn',
    '/usr/local/bin/mvn',
    '/usr/bin/mvn',
    path.join(os.homedir(), 'apache-maven-3.9.6', 'bin', 'mvn'),
    '/Applications/IntelliJ IDEA.app/Contents/plugins/maven/lib/maven3/bin/mvn',
  ]
  for (const name of ['MAVEN_HOME', 'M2_HOME']) {
    const home = (process.env[name] || '').trim()
    if (!home) continue
    const base = path.join(expandHome(home), 'bin')
    candidates.push(path.join(base, 'mvn'), path.join(base, 'mvn.cmd'), path.join(base, 'mvn.bat'))
  }
  if (process.platform === 'win32') {
    for (const name of ['ProgramFiles', 'ProgramFiles(x86)']) {
      const root = (process.env[name] || '').trim()
      if (!root) continue
      const programFiles = path.join(root)
      try {
        for (const entry of fs.readdirSync(programFiles)) {
          if (!/^apache-maven/i.test(entry)) continue
          for (const file of ['mvn.cmd', 'mvn.bat', 'mvn']) {
            const candidate = path.join(programFiles, entry, 'bin', file)
            if (fs.existsSync(candidate)) candidates.push(candidate)
          }
        }
      } catch {
        /* 目录不可读 */
      }
    }
    const userMavenBin = path.join(os.homedir(), 'apache-maven-3.9.6', 'bin')
    candidates.push(path.join(userMavenBin, 'mvn.cmd'), path.join(userMavenBin, 'mvn.bat'))
  }
  return [...new Set(candidates)]
}

function defaultGradleCandidates() {
  const candidates = ['/opt/homebrew/bin/gradle', '/usr/local/bin/gradle', '/usr/bin/gradle']
  const gradleHome = (process.env.GRADLE_HOME || '').trim()
  if (gradleHome) {
    const base = path.join(expandHome(gradleHome), 'bin')
    candidates.push(path.join(base, 'gradle'), path.join(base, 'gradle.bat'))
  }
  return [...new Set(candidates)]
}

function defaultNpmCandidates() {
  const home = os.homedir()
  const candidates = [
    '/opt/homebrew/bin/npm',
    '/usr/local/bin/npm',
    '/usr/bin/npm',
    path.join(home, '.volta', 'bin', 'npm'),
  ]
  const nvmDir = expandHome(process.env.NVM_DIR || path.join(home, '.nvm'))
  const versionsDir = path.join(nvmDir, 'versions', 'node')
  if (fs.existsSync(versionsDir)) {
    try {
      const versions = fs.readdirSync(versionsDir).sort().reverse()
      for (const version of versions) {
        const candidate = path.join(versionsDir, version, 'bin', 'npm')
        if (fs.existsSync(candidate)) candidates.push(candidate)
      }
    } catch {
      /* 目录不可读 */
    }
  }
  const fnmDir = path.join(home, '.fnm', 'node-versions')
  if (fs.existsSync(fnmDir)) {
    try {
      const versions = fs.readdirSync(fnmDir).sort().reverse()
      for (const version of versions) {
        const candidate = path.join(fnmDir, version, 'installation', 'bin', 'npm')
        if (fs.existsSync(candidate)) candidates.push(candidate)
      }
    } catch {
      /* 目录不可读 */
    }
  }
  if (process.platform === 'win32') {
    const programFiles = (process.env.ProgramFiles || '').trim()
    const programFilesX86 = (process.env['ProgramFiles(x86)'] || '').trim()
    candidates.push(
      programFiles ? path.join(programFiles, 'nodejs', 'npm.cmd') : '',
      programFilesX86 ? path.join(programFilesX86, 'nodejs', 'npm.cmd') : '',
      path.join(home, 'AppData', 'Roaming', 'nvm', 'npm.exe'),
      path.join(home, 'AppData', 'Roaming', 'npm', 'npm.cmd'),
      path.join(home, 'AppData', 'Roaming', 'nvm', 'npm.cmd'),
      path.join(home, 'AppData', 'Local', 'Volta', 'bin', 'npm.cmd'),
      path.join(home, 'scoop', 'apps', 'nodejs', 'current', 'npm.cmd'),
    )
  }
  return [...new Set(candidates.filter(Boolean))]
}

function resolveCommand(name, candidates) {
  const found = findInPath(name)
  if (found) return found
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  throw new Error(`未找到可用的 ${name} 命令，请安装后重试，或在系统 PATH 中配置它。`)
}

function resolveConfiguredCommand(value, label) {
  const expanded = expandHome(value)
  if (fs.existsSync(expanded)) return expanded
  const found = findInPath(value)
  if (found) return found
  throw new Error(`${label} 工具无效：${value}`)
}

function resolveMavenRepo(configured) {
  if (configured) return expandHome(configured)
  const legacy = path.join(os.homedir(), 'maven')
  return fs.existsSync(legacy) ? legacy : ''
}

function resolveMavenSettings(configured) {
  if (configured) return expandHome(configured)
  for (const candidate of [
    path.join(os.homedir(), 'maven_config', 'settings_aliyun.xml'),
    path.join(os.homedir(), '.m2', 'settings.xml'),
  ]) {
    if (fs.existsSync(candidate)) return candidate
  }
  return ''
}

function wrapCommand(command) {
  if (process.platform === 'win32' && command.length && ['.cmd', '.bat'].includes(path.extname(command[0]).toLowerCase())) {
    return ['cmd', '/c', ...command]
  }
  return command
}

function killTree(child) {
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'])
    } else {
      process.kill(-child.pid, 'SIGTERM')
    }
  } catch {
    /* 进程已退出 */
  }
}

function runProcess(command, cwd, env, { log, signal }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('部署已停止'))
      return
    }
    log(`$ ${command.map(shellQuote).join(' ')}`)
    const [file, ...args] = wrapCommand(command)
    const child = spawn(file, args, {
      cwd,
      env,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let settled = false
    let buffer = ''

    const emit = (chunk) => {
      buffer += chunk.toString('utf8')
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) log(line.replace(/\r$/, ''))
    }
    const abort = () => killTree(child)

    signal.addEventListener('abort', abort, { once: true })
    child.stdout.on('data', emit)
    child.stderr.on('data', emit)
    child.on('error', (error) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', abort)
      reject(error)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', abort)
      if (buffer.length) log(buffer.replace(/\r$/, ''))
      if (signal.aborted) {
        reject(new Error('部署已停止'))
      } else if (code !== 0) {
        reject(new Error(`命令执行失败，退出码：${code}`))
      } else {
        resolve()
      }
    })
  })
}

const WALK_SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg', '.gradle', '.idea', 'dist'])
const WALK_MAX_DEPTH = 8

/** 异步遍历：同步递归会阻塞事件循环，日志、进度与「停止部署」都会卡住。 */
async function walkJars(projectDir) {
  const jars = []
  const seen = new Set()
  const walk = async (directory, depth) => {
    if (depth > WALK_MAX_DEPTH) return
    let entries
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true })
    } catch {
      return
    }
    const name = path.basename(directory)
    const isTarget = name === 'target'
    const isGradleLibs = name === 'libs' && path.basename(path.dirname(directory)) === 'build'
    if (isTarget || isGradleLibs) {
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.jar')) continue
        if (/-sources\.jar$|-javadoc\.jar$|-plain\.jar$/.test(entry.name)) continue
        const resolved = path.resolve(directory, entry.name)
        if (seen.has(resolved)) continue
        seen.add(resolved)
        jars.push(resolved)
      }
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (WALK_SKIP_DIRS.has(entry.name)) continue
      await walk(path.join(directory, entry.name), depth + 1)
    }
  }
  await walk(projectDir, 0)
  return jars.sort((a, b) => {
    const left = `${path.dirname(a)}/${path.basename(a)}`
    const right = `${path.dirname(b)}/${path.basename(b)}`
    return left < right ? -1 : left > right ? 1 : 0
  })
}

export function artifactIdentifier(projectDir, artifact) {
  const resolved = path.resolve(expandHome(artifact))
  const relative = path.relative(projectDir, resolved)
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join('/')
  }
  return resolved.split(path.sep).join('/')
}

export function matchSelectedArtifact(projectDir, jars, selectedArtifact) {
  const normalized = String(selectedArtifact || '').trim().replaceAll('\\', '/')
  if (!normalized) return null
  const matchedByName = []
  for (const jar of jars) {
    const resolved = path.resolve(jar)
    const candidates = new Set([
      artifactIdentifier(projectDir, resolved),
      resolved.split(path.sep).join('/'),
      path.basename(resolved),
    ])
    if (candidates.has(normalized)) return resolved
    if (normalized === path.basename(resolved)) matchedByName.push(resolved)
  }
  if (!normalized.includes('/') && matchedByName.length === 1) return matchedByName[0]
  return null
}

function zipDirectory(sourceDir, outputFile) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(outputFile)
    const archive = archiver('zip', { zlib: { level: 9 } })
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      // 不关流会留下半成品 zip 与未释放的 fd。
      try {
        output.destroy()
      } catch {
        /* 已关闭 */
      }
      try {
        if (fs.existsSync(outputFile)) fs.unlinkSync(outputFile)
      } catch {
        /* 清理失败不影响错误上报 */
      }
      reject(error)
    }
    output.on('close', () => {
      if (settled) return
      settled = true
      resolve()
    })
    output.on('error', fail)
    archive.on('error', fail)
    archive.on('warning', (error) => {
      if (error.code !== 'ENOENT') fail(error)
    })
    archive.pipe(output)
    archive.directory(sourceDir, false)
    archive.finalize()
  })
}

export class BuildDeployService {
  constructor({ log, progress, selectArtifact, signal }) {
    this.log = log || (() => {})
    this.progress = progress || (() => {})
    this.selectArtifact = selectArtifact
    this.signal = signal || new AbortController().signal
    this.mavenCandidates = defaultMavenCandidates()
    this.gradleCandidates = defaultGradleCandidates()
    this.npmCandidates = defaultNpmCandidates()
    this.client = null
    this.sftp = null
  }

  cancel() {
    closeQuietly(this.sftp)
    closeQuietly(this.client)
  }

  async run(rawConfig) {
    const config = { ...rawConfig }
    this.lastConfig = config
    const rawProjectDir = String(config.project_dir || '').trim()
    if (!rawProjectDir) throw new Error('项目目录不能为空，请先编辑项目填写本地目录')
    const projectDir = path.resolve(expandHome(rawProjectDir))
    if (!fs.existsSync(projectDir)) throw new Error(`项目目录不存在：${projectDir}`)
    if (!fs.statSync(projectDir).isDirectory()) throw new Error(`项目目录不是目录：${projectDir}`)

    const projectType = detectProjectType(projectDir, config.project_type)
    this.log(`项目类型：${projectType}`)
    const artifact = await this.build(projectDir, projectType, config)
    this.log(`构建产物：${artifact}`)
    await this.deploy(config, artifact, projectType)
    this.log('全部完成。')
    return config
  }

  async build(projectDir, projectType, config) {
    if (projectType === 'springboot') return this.buildSpringboot(projectDir, config)
    if (projectType === 'vite') return this.buildVite(projectDir, String(config.build_target || '').trim())
    throw new Error(`不支持的项目类型：${projectType}`)
  }

  buildJavaEnv(jdkPath) {
    const env = { ...process.env }
    if (!jdkPath) return env
    const jdkHome = path.resolve(expandHome(jdkPath))
    const javaBinary = ['java', 'java.exe']
      .map((name) => path.join(jdkHome, 'bin', name))
      .find((candidate) => fs.existsSync(candidate))
    if (!javaBinary) throw new Error(`JDK 路径无效：${jdkHome}`)
    env.JAVA_HOME = jdkHome
    env.PATH = `${path.dirname(javaBinary)}${path.delimiter}${env.PATH || ''}`
    this.log(`使用 JDK：${jdkHome}`)
    return env
  }

  buildNodeEnv() {
    const env = { ...process.env }
    const npmCommand = resolveCommand('npm', this.npmCandidates)
    const npmPath = path.resolve(expandHome(npmCommand))
    if (!fs.existsSync(npmPath)) throw new Error(`npm 路径无效：${npmCommand}`)
    const nodeBinDir = path.dirname(npmPath)
    env.PATH = env.PATH ? `${nodeBinDir}${path.delimiter}${env.PATH}` : nodeBinDir
    return { npmCommand: npmPath, env }
  }

  async buildSpringboot(projectDir, config) {
    const buildTarget = String(config.build_target || '').trim()
    const env = this.buildJavaEnv(String(config.jdk_path || '').trim())
    const profile = buildTarget || 'default'
    this.log(`Spring Boot 打包环境：${profile}`)

    if (fs.existsSync(path.join(projectDir, 'pom.xml'))) {
      const configured = String(config.maven_command || '').trim()
      const maven = configured
        ? resolveConfiguredCommand(configured, 'Maven')
        : resolveCommand('mvn', this.mavenCandidates)
      this.log(`使用 Maven：${maven}`)
      const command = [maven]
      const mavenRepo = resolveMavenRepo(String(config.maven_repo || '').trim())
      const mavenSettings = resolveMavenSettings(String(config.maven_settings || '').trim())
      if (mavenRepo) command.push(`-Dmaven.repo.local=${mavenRepo}`)
      if (mavenSettings) command.push('-s', mavenSettings)
      command.push('clean', 'package', '-DskipTests')
      if (buildTarget && buildTarget !== 'default') command.push(`-Dspring.profiles.active=${buildTarget}`)
      await runProcess(command, projectDir, env, { log: this.log, signal: this.signal })
    } else {
      const wrapper = this.resolveGradleWrapper(projectDir)
      if (wrapper) {
        fs.chmodSync(wrapper, fs.statSync(wrapper).mode | 0o111)
        this.log(`使用 Gradle：${wrapper}`)
      } else {
        this.log(`使用 Gradle：${resolveCommand('gradle', this.gradleCandidates)}`)
      }
      const command = [wrapper || resolveCommand('gradle', this.gradleCandidates), 'clean', 'bootJar']
      if (buildTarget && buildTarget !== 'default') command.push(`-Dspring.profiles.active=${buildTarget}`)
      await runProcess(command, projectDir, env, { log: this.log, signal: this.signal })
    }

    const jars = await walkJars(projectDir)
    if (!jars.length) throw new Error('未找到 Spring Boot jar 产物')
    if (jars.length === 1) {
      config.selected_artifact = artifactIdentifier(projectDir, jars[0])
      return jars[0]
    }

    const remembered = matchSelectedArtifact(
      projectDir,
      jars,
      String(config.selected_artifact || '').trim(),
    )
    if (remembered) {
      config.selected_artifact = artifactIdentifier(projectDir, remembered)
      this.log(`检测到多个 Spring Boot jar，已自动使用上次选择的产物：${config.selected_artifact}`)
      return remembered
    }

    this.log('检测到多个 Spring Boot jar，请选择需要上传的产物。')
    if (!this.selectArtifact) throw new ArtifactSelectionRequired(jars)
    const selected = await this.selectArtifact(jars)
    if (!selected) throw new Error('已取消 jar 选择')
    const selectedResolved = path.resolve(expandHome(selected))
    const matched = jars.find((jar) => path.resolve(jar) === selectedResolved)
    if (!matched) throw new Error('所选 jar 不在本次构建结果中')
    config.selected_artifact = artifactIdentifier(projectDir, matched)
    this.log(`已选择上传产物：${config.selected_artifact}`)
    return matched
  }

  async buildVite(projectDir, buildTarget) {
    const scriptName = buildTarget || 'build'
    const { npmCommand, env } = this.buildNodeEnv()
    this.log(`使用 npm：${npmCommand}`)
    this.log(`前端构建命令：npm run ${scriptName}`)
    await this.ensureNodeModules(projectDir, env, npmCommand)
    await runProcess([npmCommand, 'run', scriptName], projectDir, env, {
      log: this.log,
      signal: this.signal,
    })

    const distDir = path.join(projectDir, 'dist')
    if (!fs.existsSync(distDir)) throw new Error('未找到 dist 目录')
    const output = path.join(projectDir, `${path.basename(projectDir)}-dist.zip`)
    if (fs.existsSync(output)) fs.unlinkSync(output)
    await zipDirectory(distDir, output)
    return output
  }

  /**
   * 依赖未变化时跳过安装：每次部署都 npm install 既慢又会改动 node_modules。
   * package.json / lockfile 的 size+mtime 变化后才重装，有 lockfile 时用更可复现的 npm ci。
   */
  async ensureNodeModules(projectDir, env, npmCommand) {
    const modulesDir = path.join(projectDir, 'node_modules')
    const marker = path.join(modulesDir, '.fastbuild-install.json')
    const sources = [
      path.join(projectDir, 'package.json'),
      ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']
        .map((name) => path.join(projectDir, name))
        .find((file) => fs.existsSync(file)) || '',
    ].filter(Boolean)
    let fingerprint = ''
    try {
      fingerprint = sources
        .map((file) => {
          const stat = fs.statSync(file)
          return `${path.basename(file)}:${stat.size}:${Math.trunc(stat.mtimeMs)}`
        })
        .join('|')
    } catch {
      fingerprint = ''
    }
    const hasLockfile = sources.length > 1
    if (fs.existsSync(modulesDir) && fingerprint) {
      try {
        const previous = JSON.parse(fs.readFileSync(marker, 'utf8'))
        if (previous?.fingerprint === fingerprint) {
          this.log('前端依赖未变化，跳过 npm install。')
          return
        }
      } catch {
        /* 标记缺失或损坏时重新安装 */
      }
    }
    const installArgs = hasLockfile ? ['ci'] : ['install']
    this.log(`安装前端依赖：npm ${installArgs.join(' ')}`)
    await runProcess([npmCommand, ...installArgs], projectDir, env, {
      log: this.log,
      signal: this.signal,
    })
    try {
      fs.mkdirSync(modulesDir, { recursive: true })
      fs.writeFileSync(marker, JSON.stringify({ fingerprint }), 'utf8')
    } catch {
      /* 写标记失败只影响下次是否重装 */
    }
  }

  resolveGradleWrapper(projectDir) {
    const names = process.platform === 'win32' ? ['gradlew.bat', 'gradlew'] : ['gradlew', 'gradlew.bat']
    for (const name of names) {
      const candidate = path.join(projectDir, name)
      if (fs.existsSync(candidate)) return candidate
    }
    return null
  }

  async deploy(config, artifact, projectType) {
    const remoteDir = resolveRemoteDir(config.server_dir)

    const timestamp = backupTimestamp()
    const token = crypto.randomUUID().replaceAll('-', '')
    let backupPath = ''
    let remoteArtifact = ''
    let remoteArchive = ''
    let preparedDir = ''
    let prepareCommand = ''
    let publishCommand = ''
    let cleanupPaths = []

    if (projectType === 'vite') {
      const parentDir = posix.dirname(remoteDir) || '.'
      const baseName = posix.basename(remoteDir)
      remoteArchive = posix.join(parentDir, `.${baseName}.upload_${token}.zip`)
      preparedDir = posix.join(parentDir, `.${baseName}.deploy_${token}`)
      cleanupPaths = [remoteArchive, preparedDir]
      backupPath = `${remoteDir}.bak_${timestamp}`
      prepareCommand =
        `mkdir -p -- ${shellQuote(parentDir)}; ` +
        buildStaleUploadCleanup(
          [
            posix.join(parentDir, `.${baseName}.upload_`),
            posix.join(parentDir, `.${baseName}.deploy_`),
          ],
          { recursive: true },
        )
      publishCommand = buildVitePublishCommand(remoteDir, remoteArchive, preparedDir, backupPath)
    } else {
      remoteArtifact = posix.join(remoteDir, path.basename(artifact))
      remoteArchive = posix.join(remoteDir, `.${path.basename(artifact)}.upload_${token}`)
      cleanupPaths = [remoteArchive]
      backupPath = `${remoteArtifact}.bak_${timestamp}`
      prepareCommand =
        `mkdir -p -- ${shellQuote(remoteDir)}; ` +
        buildStaleUploadCleanup([posix.join(remoteDir, `.${path.basename(artifact)}.upload_`)])
      publishCommand = buildSpringbootPublishCommand(remoteArtifact, remoteArchive, backupPath)
    }

    this.log(`连接服务器：${config.username}@${config.server_ip}:${config.server_port}`)
    try {
      this.client = await connectServer(config)
      await this.execRemote(prepareCommand)
      this.log(`上传临时文件：${remoteArchive}`)
      this.sftp = await openSftp(this.client)
      const total = Math.max(fs.statSync(artifact).size, 1)
      this.progress(0, total, 'upload')
      await uploadFile(this.sftp, artifact, remoteArchive, {
        signal: this.signal,
        onProgress: (transferred, uploadedTotal) => {
          this.progress(transferred, Math.max(uploadedTotal, 1), 'upload')
        },
      })
      this.progress(total, total, 'upload')
      closeQuietly(this.sftp)
      this.sftp = null

      this.progress(total, total, 'publish')
      await this.execRemote(publishCommand)
      await this.cleanupRemote(cleanupPaths)
      cleanupPaths = []
      this.progress(total, total, 'start')
      await this.startRemote(remoteDir, projectType, String(config.startup_command || '').trim())
    } finally {
      if (this.sftp) {
        closeQuietly(this.sftp)
        this.sftp = null
      }
      if (cleanupPaths.length) await this.cleanupRemote(cleanupPaths)
      closeQuietly(this.client)
      this.client = null
    }
  }

  async execRemote(command) {
    if (this.signal.aborted) throw new Error('部署已停止')
    this.log(`remote$ ${command}`)
    const result = await execRemote(this.client, command, { onLine: this.log, signal: this.signal })
    if (result.code !== 0) {
      if (this.signal.aborted) throw new Error('部署已停止')
      throw new Error(`远程命令执行失败，退出码：${result.code}`)
    }
    return result
  }

  async cleanupRemote(paths) {
    if (!paths.length) return
    const command = `rm -rf -- ${paths.map(shellQuote).join(' ')}`
    try {
      const result = await execRemote(this.client, command, { signal: this.signal })
      if (result.code !== 0) {
        this.log('清理服务器临时部署文件失败，下次部署前会自动重试清理。')
      }
    } catch (error) {
      this.log(`清理服务器临时部署文件失败（${paths.join(' ')}）：${error.message}`)
    }
  }

  async startRemote(remoteDir, projectType, startupCommand) {
    if (!startupCommand) {
      if (projectType === 'vite') this.log('未填写启动脚本命令，已完成前端目录切换。')
      else this.log('未填写启动脚本命令，已完成构建产物上传。')
      return
    }
    this.log(`remote$ cd ${shellQuote(remoteDir)} && ${startupCommand}`)
    const result = await execRemote(this.client, `cd ${shellQuote(remoteDir)} && ${startupCommand}`, {
      onLine: this.log,
      signal: this.signal,
      timeoutMs: STARTUP_COMMAND_TIMEOUT_MS,
    })
    if (result.timedOut) {
      // 启动命令很可能是常驻进程（java -jar / node server），不会自己退出。
      this.log(`启动命令在 ${STARTUP_COMMAND_TIMEOUT_MS / 1000}s 内未退出，已断开输出（视为启动成功）。`)
      return
    }
    if (result.code !== 0) {
      if (this.signal.aborted) throw new Error('部署已停止')
      throw new Error(`启动命令执行失败，退出码：${result.code}`)
    }
  }
}
