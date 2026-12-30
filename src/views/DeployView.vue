<script>
// 桌面服务空闲回收后，仍可通过后退查看刚结束的部署。只引用已有的有界日志。
let lastCompleted = null
</script>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { CopyDocument } from '@element-plus/icons-vue'
import { LogBuffer } from '../../shared/log-buffer.js'
import { api, eventStream, isTauri } from '../api/client.js'

const route = useRoute()
const router = useRouter()

const deployId = computed(() => String(route.params.id))
const session = ref(null)
const logs = shallowRef([])
const progress = ref({ current: 0, total: 0, phase: '', percent: 0 })
const status = ref('running')
const statusMessage = ref('')
const stopping = ref(false)
const autoScroll = ref(true)
const artifactDialog = ref({
  visible: false,
  projectName: '',
  projectDir: '',
  candidates: [],
  selected: '',
  submitting: false,
})
const logBody = ref(null)
let source = null
let disposed = false

// 日志聚合：mvn 一次能刷出几百行（javac verbose），逐行渲染会把 WebView 主线程占满，
// 表现为日志静止、停止/返回按钮点不动。先入缓冲，按时间窗口批量插入。
const LOG_BATCH = 300
const FLUSH_INTERVAL_MS = 80
let buffer = new LogBuffer((line) => line.text)
let flushTimer = 0
let scrollFrame = 0
let flushing = false
let logSeq = 0
let streamSeq = 0

const running = computed(() => status.value === 'running' || status.value === 'stopping')
const isUploading = computed(() => progress.value.phase === 'upload')
const percent = computed(() => {
  if (status.value === 'success') return 100
  return Math.min(100, Math.max(0, progress.value.percent || 0))
})

const statusText = computed(() => {
  if (status.value === 'success') return statusMessage.value || '部署完成'
  if (status.value === 'failed') return statusMessage.value || '部署失败'
  if (status.value === 'stopped') return statusMessage.value || '部署已停止'
  if (status.value === 'stopping') return '正在停止...'
  if (artifactDialog.value.visible) return '等待选择上传产物...'
  const phase = progress.value.phase
  if (phase === 'upload') return '正在上传构建产物...'
  if (phase === 'publish') return '正在切换线上版本...'
  if (phase === 'start') return '正在执行启动命令...'
  return '正在构建...'
})

const statusTone = computed(() => {
  if (status.value === 'success') return 'success'
  if (status.value === 'failed') return 'failed'
  if (status.value === 'stopped') return 'stopped'
  return 'running'
})

const project = computed(() => session.value?.project || {})
const logCount = computed(() => logs.value.length)

const artifactCandidates = computed(() => artifactDialog.value.candidates)

function queueLog(line) {
  logSeq += 1
  buffer.push({ id: logSeq, text: line, tone: lineTone(line) })
  if (!document.hidden && !flushTimer && !flushing) {
    flushTimer = setTimeout(flushLogs, FLUSH_INTERVAL_MS)
  }
}

function yieldToMain() {
  if (typeof window.scheduler?.yield === 'function') return window.scheduler.yield()
  return new Promise((resolve) => setTimeout(resolve, 0))
}

async function flushLogs() {
  flushTimer = 0
  if (flushing) return
  flushing = true
  try {
    while (!disposed && !document.hidden && buffer.items.length) {
      const lines = buffer.items
      // id 连续，超过窗口的积压可直接跳过。只发布浅快照，避免代理每一行。
      const lastId = logs.value[logs.value.length - 1]?.id || 0
      const rendered = Math.max(0, lastId - lines[0].id + 1)
      logs.value = lines.slice(0, rendered + LOG_BATCH)
      if (logs.value.length === lines.length) break
      await yieldToMain()
    }
  } finally {
    flushing = false
  }
  if (!disposed && !document.hidden) scheduleScroll()
}

function onVisibilityChange() {
  clearTimeout(flushTimer)
  flushTimer = 0
  if (!document.hidden) flushLogs()
}

function lineTone(line) {
  if (line.startsWith('remote$ ')) return 'remote'
  if (line.startsWith('$ ')) return 'command'
  if (line.startsWith('✓')) return 'success'
  if (line.startsWith('✗')) return 'error'
  if (line.startsWith('清理服务器')) return 'muted'
  return ''
}

function relativePath(candidate, baseDir) {
  const normalizedBase = String(baseDir || '').replace(/\/+$/, '')
  if (normalizedBase && candidate.startsWith(`${normalizedBase}/`)) {
    return candidate.slice(normalizedBase.length + 1)
  }
  return candidate
}

function handleEvent(type, data) {
  if (type === 'state') {
    if (data.status === 'stopping') status.value = 'stopping'
    return
  }
  if (type === 'log') {
    queueLog(data.line)
    return
  }
  if (type === 'progress') {
    progress.value = data
    return
  }
  if (type === 'artifact-request') {
    artifactDialog.value = {
      visible: true,
      projectName: data.projectName || '',
      projectDir: data.projectDir || '',
      candidates: data.candidates || [],
      selected: data.candidates?.[0] || '',
      submitting: false,
    }
    queueLog('检测到多个 Spring Boot jar，等待选择上传产物...')
    return
  }
  if (type === 'artifact-resolved') {
    artifactDialog.value.visible = false
    return
  }
  if (type === 'done') {
    artifactDialog.value.visible = false
    status.value = data.status
    statusMessage.value = data.message
    stopping.value = false
    progress.value = {
      ...progress.value,
      percent: data.status === 'success' ? 100 : progress.value.percent,
    }
    if (data.status === 'success') queueLog(`✓ ${data.message || '部署完成！'}`)
    else if (data.status === 'failed') queueLog(`✗ 错误：${data.message}`)
    else queueLog(`✗ ${data.message || '部署已停止'}`)
    if (isTauri) {
      lastCompleted = { session: session.value, progress: progress.value, buffer, ...data }
    }
    source?.close()
    source = null
  }
}

async function subscribe() {
  streamSeq += 1
  const current = streamSeq
  source?.close()
  source = null
  let next
  try {
    next = await eventStream(`/deploys/${deployId.value}/events`)
  } catch {
    return
  }
  if (disposed || current !== streamSeq) {
    try {
      next.close()
    } catch {
      /* 已关闭 */
    }
    return
  }
  source = next
  for (const type of [
    'state',
    'log',
    'progress',
    'artifact-request',
    'artifact-resolved',
    'done',
  ]) {
    next.addEventListener(type, (event) => {
      try {
        handleEvent(type, JSON.parse(event.data))
      } catch {
        /* 忽略无法解析的事件 */
      }
    })
  }
}

function resetState() {
  logs.value = []
  buffer = new LogBuffer((line) => line.text)
  progress.value = { current: 0, total: 0, phase: '', percent: 0 }
  status.value = 'running'
  statusMessage.value = ''
  stopping.value = false
  artifactDialog.value = {
    visible: false,
    projectName: '',
    projectDir: '',
    candidates: [],
    selected: '',
    submitting: false,
  }
  session.value = null
}

async function connect() {
  const id = deployId.value
  if (lastCompleted?.session.id === id) {
    session.value = lastCompleted.session
    progress.value = lastCompleted.progress
    status.value = lastCompleted.status
    statusMessage.value = lastCompleted.message
    buffer = lastCompleted.buffer
    flushLogs()
    return
  }
  try {
    const data = await api.get(`/deploys/${id}`)
    if (disposed || id !== deployId.value) return
    lastCompleted = null
    session.value = data.session
    status.value = data.session.status
    statusMessage.value = data.session.message || ''
    await subscribe()
  } catch (error) {
    if (disposed || id !== deployId.value) return
    status.value = 'failed'
    statusMessage.value = error.message
    queueLog(`✗ ${error.message}`)
  }
}

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  connect()
})

// /deploy/A → /deploy/B 会复用同一个组件：必须重新拉会话与订阅，否则一直显示 A 的日志。
watch(deployId, (current, previous) => {
  if (current === previous) return
  stopStream()
  resetState()
  connect()
})

function stopStream() {
  streamSeq += 1
  source?.close()
  source = null
  clearTimeout(flushTimer)
  flushTimer = 0
  cancelAnimationFrame(scrollFrame)
  scrollFrame = 0
}

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange)
  disposed = true
  stopStream()
})

onBeforeRouteLeave(stopStream)

function scheduleScroll() {
  if (!autoScroll.value || scrollFrame) return
  // 读 scrollHeight / 写 scrollTop 放到下一帧，一批日志只滚动一次。
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    const element = logBody.value
    if (!element) return
    element.scrollTop = element.scrollHeight
  })
}

watch(autoScroll, (enabled) => {
  if (enabled) scheduleScroll()
})

async function stopDeploy() {
  if (!running.value || stopping.value) return
  stopping.value = true
  try {
    await api.post(`/deploys/${deployId.value}/stop`, {})
  } catch (error) {
    ElMessage.error(error.message)
    stopping.value = false
  }
}

function backToList() {
  router.push('/projects')
}

async function confirmArtifact() {
  artifactDialog.value.submitting = true
  try {
    await api.post(`/deploys/${deployId.value}/artifact`, {
      path: artifactDialog.value.selected || null,
    })
    if (artifactDialog.value.selected) {
      queueLog(`已确认上传产物：${artifactDialog.value.selected.split('/').pop()}`)
    }
    artifactDialog.value.visible = false
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    artifactDialog.value.submitting = false
  }
}

async function cancelArtifact() {
  artifactDialog.value.submitting = true
  try {
    await api.post(`/deploys/${deployId.value}/artifact`, { path: null })
    queueLog('已取消上传产物选择。')
    artifactDialog.value.visible = false
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    artifactDialog.value.submitting = false
  }
}

async function copyLogs() {
  const text = buffer.items.map((line) => line.text).join('\n')
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('日志已复制到剪贴板')
  } catch {
    const textarea = document.createElement('textarea')
    textarea.value = text
    document.body.appendChild(textarea)
    textarea.select()
    document.execCommand('copy')
    textarea.remove()
    ElMessage.success('日志已复制到剪贴板')
  }
}
</script>

<template>
  <div class="page deploy-page">
    <header class="page-header deploy-heading">
      <div>
        <h1 class="page-title">
          部署日志
          <span v-if="project.name" class="deploy-title__project">· {{ project.name }}</span>
        </h1>
        <div class="deploy-route">
          <span>{{ project.project_dir || '—' }}</span>
          <span class="deploy-route__arrow">→</span>
          <span class="deploy-route__value">
            {{ project.server_ip || '—' }}:{{ project.server_dir || '—' }}
          </span>
        </div>
      </div>
      <div class="page-header__actions">
        <el-button
          type="danger"
          :disabled="!running || status === 'stopping'"
          :loading="stopping"
          @click="stopDeploy"
        >
          停止部署
        </el-button>
        <el-button @click="backToList">返回列表</el-button>
      </div>
    </header>

    <div class="page-body deploy-body">
      <div class="deploy-progress-panel">
        <div class="progress-meta">
          <span class="deploy-status" :class="`deploy-status--${statusTone}`">
            <span class="deploy-status__dot" />
            {{ statusText }}
          </span>
          <span class="progress-meta__percent">{{ percent }}%</span>
        </div>
        <div class="progress-track">
          <div
            class="progress-fill"
            :class="{ 'is-indeterminate': running && !isUploading }"
            :style="{ width: `${percent}%` }"
          />
        </div>
      </div>

      <div class="log-panel">
        <div class="log-toolbar">
          <span>构建与部署输出</span>
          <span class="log-toolbar__spacer" />
          <span>{{ logCount }} 行</span>
          <el-checkbox v-model="autoScroll" size="small">自动滚动</el-checkbox>
          <el-button :icon="CopyDocument" :disabled="!logCount" @click="copyLogs">
            复制日志
          </el-button>
        </div>
        <div ref="logBody" class="log-body">
          <div v-if="!logs.length" class="empty-state">等待部署输出...</div>
          <div
            v-for="line in logs"
            :key="line.id"
            class="log-line"
            :class="line.tone ? `log-line--${line.tone}` : ''"
          >{{ line.text || ' ' }}</div>
        </div>
      </div>
    </div>

    <el-dialog
      v-model="artifactDialog.visible"
      title="选择上传产物"
      width="700px"
      append-to-body
      :show-close="false"
      :close-on-click-modal="false"
      :close-on-press-escape="false"
    >
      <p class="dialog-subtitle">
        <template v-if="artifactDialog.projectName">
          项目「{{ artifactDialog.projectName }}」
        </template>
        检测到多个 Spring Boot jar，请选择需要上传的产物。建议选择最终可执行包；列表展示的是相对于项目目录的路径。
      </p>
      <div class="file-list">
        <div
          v-for="candidate in artifactCandidates"
          :key="candidate"
          class="file-row"
          :class="{ 'is-selected': artifactDialog.selected === candidate }"
          @click="artifactDialog.selected = candidate"
        >
          <el-radio v-model="artifactDialog.selected" :value="candidate">
            <span class="file-row__path">{{
              relativePath(candidate, artifactDialog.projectDir)
            }}</span>
          </el-radio>
        </div>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <div class="dialog-footer__spacer" />
          <el-button :disabled="artifactDialog.submitting" @click="cancelArtifact">取消</el-button>
          <el-button
            type="primary"
            :loading="artifactDialog.submitting"
            :disabled="!artifactDialog.selected"
            @click="confirmArtifact"
          >
            确认
          </el-button>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.deploy-page {
  height: 100%;
  overflow: hidden;
}

.deploy-title__project {
  margin-left: 4px;
  color: var(--fb-muted);
  font-weight: 500;
}

.deploy-body {
  flex: 1;
  min-height: 0;
}

.log-panel {
  flex: 1;
  min-height: 0;
}

.log-toolbar :deep(.el-checkbox__label) {
  font-size: 11px;
}

.file-row :deep(.el-radio) {
  display: flex;
  width: 100%;
  height: 100%;
  margin-right: 0;
}

.file-row :deep(.el-radio__label) {
  flex: 1;
  overflow: hidden;
  padding-left: 8px;
}

:deep(.el-dialog__body) .file-list {
  margin-top: 4px;
}
</style>
