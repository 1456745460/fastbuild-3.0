<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus, Rank, Search } from '@element-plus/icons-vue'
import PageHeader from '../components/PageHeader.vue'
import BackupDialog from '../components/dialogs/BackupDialog.vue'
import ProjectDialog from '../components/dialogs/ProjectDialog.vue'
import { api } from '../api/client.js'
import {
  loadProjects,
  loadServers,
  projectTypeLabel,
  projectTypeTone,
  scanJdk,
  store,
} from '../store.js'

const router = useRouter()
const loading = ref(false)
const keyword = ref('')
const startingId = ref('')
const dialogVisible = ref(false)
const editingProject = ref(null)
const backupVisible = ref(false)
const backupProject = ref(null)
const tableCardRef = ref(null)
const draggingId = ref('')
const dropTarget = ref({ id: '', after: false })
const savingOrder = ref(false)

const searching = computed(() => keyword.value.trim().length > 0)

const filteredProjects = computed(() => {
  const word = keyword.value.trim().toLowerCase()
  if (!word) return store.projects
  return store.projects.filter((project) => searchText(project).toLowerCase().includes(word))
})

function searchText(project) {
  const server = serverFor(project)
  return [
    project.name,
    projectTypeLabel(project.project_type),
    project.server_ip,
    project.server_dir,
    project.project_dir,
    project.build_target,
    project.selected_artifact,
    server?.name,
    server?.server_ip,
    server?.server_port,
    server?.username,
  ]
    .filter(Boolean)
    .join(' ')
}

function serverFor(project) {
  return (
    store.servers.find((server) => server.id === project.server_id) ||
    store.servers.find(
      (server) =>
        server.server_ip === project.server_ip && server.username === project.username,
    ) ||
    null
  )
}

function canBrowseBackups(project) {
  return Boolean(
    project.server_ip?.trim() && project.username?.trim() && project.server_dir?.trim(),
  )
}

async function refresh() {
  loading.value = true
  try {
    await Promise.all([loadProjects(), loadServers()])
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    loading.value = false
  }
}

onMounted(async () => {
  await refresh()
  syncDraggableRows()
})

watch(dialogVisible, (open) => {
  if (open && !store.jdkScanned) {
    scanJdk().catch(() => {
      /* JDK 扫描失败不阻塞项目集使用 */
    })
  }
})

function openCreate() {
  editingProject.value = null
  dialogVisible.value = true
}

function openEdit(project) {
  editingProject.value = project
  dialogVisible.value = true
}

async function onSaved() {
  await loadProjects()
}

async function remove(project) {
  try {
    await ElMessageBox.confirm(`确定要删除项目「${project.name}」吗？`, '确认删除', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      autofocus: false,
    })
  } catch {
    return
  }
  try {
    const data = await api.delete(`/projects/${project.id}`)
    store.projects = data.projects
    ElMessage.success('项目已删除')
  } catch (error) {
    ElMessage.error(error.message)
  }
}

function projectRowFromEvent(event) {
  const target = event.target
  if (!(target instanceof Element)) return null
  const row = target.closest('tr.el-table__row')
  if (!row) return null
  // 用行内的项目 id 定位，不再靠“第几行”推算：表格排序/虚拟滚动或固定列都不会错位。
  const projectId = row.querySelector('[data-project-id]')?.getAttribute('data-project-id') || ''
  const project = projectId
    ? filteredProjects.value.find((item) => item.id === projectId)
    : null
  return project ? { row, project } : null
}

/** 行可拖拽只靠原生 draggable 属性，表格重渲染后需重新设置。 */
async function syncDraggableRows() {
  await nextTick()
  const card = tableCardRef.value
  if (!card) return
  const enabled = !searching.value
  for (const row of card.querySelectorAll('tr.el-table__row')) row.draggable = enabled
}

watch([() => filteredProjects.value.map((project) => project.id).join('|'), searching], syncDraggableRows)

function rowClassName({ row }) {
  const classes = []
  if (row.id === draggingId.value) classes.push('is-dragging')
  if (row.id === dropTarget.value.id) {
    classes.push(dropTarget.value.after ? 'is-drop-after' : 'is-drop-before')
  }
  return classes.join(' ')
}

function resetDrag() {
  draggingId.value = ''
  dropTarget.value = { id: '', after: false }
}

function onDragStart(event) {
  const hit = projectRowFromEvent(event)
  if (!hit || searching.value || savingOrder.value) {
    event.preventDefault()
    return
  }
  draggingId.value = hit.project.id
  dropTarget.value = { id: '', after: false }
  event.dataTransfer.effectAllowed = 'move'
  // Firefox 必须写入数据才会启动拖拽。
  event.dataTransfer.setData('text/plain', hit.project.id)
}

function onDragOver(event) {
  if (!draggingId.value) return
  const hit = projectRowFromEvent(event)
  if (!hit) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  if (hit.project.id === draggingId.value) {
    dropTarget.value = { id: '', after: false }
    return
  }
  const rect = hit.row.getBoundingClientRect()
  dropTarget.value = { id: hit.project.id, after: event.clientY > rect.top + rect.height / 2 }
}

async function onDrop(event) {
  if (!draggingId.value) return
  event.preventDefault()
  const from = filteredProjects.value.findIndex((project) => project.id === draggingId.value)
  const targetId = dropTarget.value.id
  const placeAfter = dropTarget.value.after
  resetDrag()
  const to = filteredProjects.value.findIndex((project) => project.id === targetId)
  if (from < 0 || to < 0 || from === to) return
  const insertAt = placeAfter ? (from < to ? to : to + 1) : from < to ? to - 1 : to
  if (insertAt === from) return

  const previous = store.projects.slice()
  const next = previous.slice()
  const [moved] = next.splice(from, 1)
  next.splice(insertAt, 0, moved)
  store.projects = next

  savingOrder.value = true
  try {
    const data = await api.post('/projects/reorder', {
      ids: next.map((project) => project.id),
    })
    store.projects = data.projects
  } catch (error) {
    store.projects = previous
    ElMessage.error(error.message)
  } finally {
    savingOrder.value = false
    syncDraggableRows()
  }
}

function openBackups(project) {
  backupProject.value = project
  backupVisible.value = true
}

async function deploy(project) {
  if (startingId.value) return
  const server = serverFor(project)
  if (project.is_production) {
    const endpoint = project.server_ip
      ? `${project.server_ip}:${project.server_port}`
      : '未配置服务器'
    const serverLine = server ? `${server.name}（${endpoint}）` : endpoint
    try {
      await ElMessageBox.confirm(
        `项目「${project.name}」看起来是生产环境。\n\n服务器：${serverLine}\n目标目录：${project.server_dir || '未配置目录'}\n\n确认要部署到生产环境吗？`,
        '确认生产环境部署',
        {
          type: 'warning',
          confirmButtonText: '仍然部署',
          cancelButtonText: '取消',
          autofocus: false,
        },
      )
    } catch {
      return
    }
  }

  startingId.value = project.id
  try {
    // confirmProduction 是给接口层的明确意图：生产项目必须带它才会被接受。
    const data = await api.post('/deploys', {
      projectId: project.id,
      confirmProduction: true,
    })
    router.push(`/deploy/${data.session.id}`)
  } catch (error) {
    if (error.status === 409) ElMessage.warning(error.message)
    else ElMessage.error(error.message)
  } finally {
    startingId.value = ''
  }
}
</script>

<template>
  <div class="page" :data-prevent-idle-exit="dialogVisible || backupVisible || startingId || keyword || undefined">
    <PageHeader title="项目集管理" description="管理需要构建部署的项目">
      <el-input
        v-model="keyword"
        class="search-input"
        placeholder="搜索项目名称、类型、服务器、目录"
        :prefix-icon="Search"
        autocomplete="off"
        clearable
      />
      <el-button type="primary" :icon="Plus" @click="openCreate">新增项目</el-button>
    </PageHeader>

    <div class="page-body">
      <div ref="tableCardRef" class="table-card">
        <el-table
          v-loading="loading"
          :data="filteredProjects"
          row-key="id"
          height="100%"
          :row-class-name="rowClassName"
          :empty-text="searching ? '没有匹配的项目' : '暂无项目，点击右上角新增项目'"
          style="width: 100%"
          @dragstart="onDragStart"
          @dragover="onDragOver"
          @drop="onDrop"
          @dragend="resetDrag"
        >
          <el-table-column label="项目名称" min-width="230">
            <template #default="{ row }">
              <div class="name-cell" :data-project-id="row.id">
                <span
                  class="drag-handle"
                  :class="{ 'is-disabled': searching }"
                  :title="searching ? '搜索状态下无法调整顺序' : '拖动调整项目顺序'"
                >
                  <el-icon><Rank /></el-icon>
                </span>
                <div class="cell-stack">
                  <span class="table-main">{{ row.name }}</span>
                  <span class="cell-stack__sub" :title="row.project_dir">{{ row.project_dir }}</span>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="类型" width="128">
            <template #default="{ row }">
              <span class="type-badge" :class="`type-badge--${projectTypeTone(row.project_type)}`">
                {{ projectTypeLabel(row.project_type) }}
              </span>
            </template>
          </el-table-column>

          <el-table-column label="服务器" width="180">
            <template #default="{ row }">
              <div class="cell-stack">
                <span class="table-path">{{ row.server_ip || '-' }}</span>
                <span v-if="serverFor(row)" class="cell-stack__sub">
                  {{ serverFor(row).name }} · {{ serverFor(row).username }}
                </span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="目录" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">
              <span class="table-path">{{ row.server_dir || '-' }}</span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="300" fixed="right">
            <template #default="{ row }">
              <div class="row-actions">
                <el-button
                  type="primary"
                  class="deploy-button"
                  :loading="startingId === row.id"
                  @click="deploy(row)"
                >
                  部署
                </el-button>
                <el-button
                  :disabled="!canBrowseBackups(row)"
                  :title="canBrowseBackups(row) ? '' : '请先配置服务器和目标目录'"
                  @click="openBackups(row)"
                >
                  浏览备份
                </el-button>
                <el-button @click="openEdit(row)">编辑</el-button>
                <el-button type="danger" @click="remove(row)">删除</el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <ProjectDialog
      v-model="dialogVisible"
      :project="editingProject"
      :servers="store.servers"
      :jdk-list="store.jdkList"
      @saved="onSaved"
    />
    <BackupDialog v-model="backupVisible" :project="backupProject" />
  </div>
</template>
