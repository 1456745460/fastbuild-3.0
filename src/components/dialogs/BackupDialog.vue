<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import { api } from '../../api/client.js'
import { formatSize } from '../../../shared/format.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  project: { type: Object, default: null },
})
const emit = defineEmits(['update:modelValue'])

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})

const tableRef = ref(null)
const entries = ref([])
const scope = ref(null)
const loading = ref(false)
const deleting = ref(false)
const selection = ref([])
const status = ref('')
const statusTone = ref('')
const deletedCount = ref(0)

const selectedNames = computed(() => selection.value.map((entry) => entry.name))
const knownSizes = computed(() => entries.value.map((entry) => entry.size_bytes))
const totalSize = computed(() => {
  if (!entries.value.length || knownSizes.value.some((size) => size === null)) return null
  return knownSizes.value.reduce((sum, size) => sum + size, 0)
})

const hint = computed(() => {
  if (!props.project) return ''
  const project = props.project
  const endpoint = `${project.username || '-'}@${project.server_ip || '-'}:${project.server_port || 22}`
  const directory = (project.server_dir || '').replace(/\/+$/, '') || '未配置目录'
  let text = `${endpoint} · 目标目录 ${directory}`
  if (scope.value?.description) {
    text += ` · 匹配 ${scope.value.description}`
    if (scope.value.relaxed) text += '（未记录构建产物名，已列出目录内全部备份）'
  }
  return text
})

async function load() {
  if (!props.project) return
  loading.value = true
  status.value = '正在读取备份…'
  statusTone.value = ''
  selection.value = []
  try {
    const data = await api.get(`/projects/${props.project.id}/backups`)
    entries.value = data.entries
    scope.value = data.scope
    await nextTick()
    tableRef.value?.clearSelection()
    if (deletedCount.value) {
      status.value = `已删除 ${deletedCount.value} 项${data.entries.length ? '' : '，暂无剩余备份'}`
      statusTone.value = 'success'
      deletedCount.value = 0
    } else if (data.entries.length) {
      status.value = '读取完成'
      statusTone.value = 'success'
    } else {
      status.value = '暂无备份'
    }
  } catch (error) {
    entries.value = []
    status.value = error.message
    statusTone.value = 'danger'
  } finally {
    loading.value = false
  }
}

function onRowClick(row, column) {
  if (loading.value || column?.type === 'selection') return
  tableRef.value?.toggleRowSelection(row)
}

function onSelectionChange(rows) {
  selection.value = rows
}

async function removeSelected() {
  if (!selectedNames.value.length || deleting.value) return
  const names = selectedNames.value
  const preview = names.slice(0, 5).map((name) => `· ${name}`).join('\n')
  const suffix = names.length > 5 ? `\n… 共 ${names.length} 项` : ''
  try {
    await ElMessageBox.confirm(
      `将从服务器删除以下 ${names.length} 个备份：\n\n${preview}${suffix}\n\n删除后无法恢复，确定继续吗？`,
      '确认删除备份',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        autofocus: false,
        customClass: 'fb-confirm',
      },
    )
  } catch {
    return
  }
  deleting.value = true
  status.value = `正在删除 ${names.length} 项…`
  statusTone.value = ''
  try {
    const data = await api.post(`/projects/${props.project.id}/backups/delete`, { names })
    deletedCount.value = data.deleted
    await load()
    ElMessage.success(`已删除 ${data.deleted} 个备份`)
  } catch (error) {
    status.value = error.message
    statusTone.value = 'danger'
    ElMessage.error(error.message)
  } finally {
    deleting.value = false
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    entries.value = []
    scope.value = null
    deletedCount.value = 0
    load()
  },
)
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="`浏览备份${project ? ' · ' + project.name : ''}`"
    width="840px"
    append-to-body
    :close-on-click-modal="false"
  >
    <p class="dialog-subtitle backup-hint">{{ hint }}</p>

    <div class="backup-toolbar">
      <span class="status-text" :class="statusTone ? `status-text--${statusTone}` : ''">
        {{ status }}
      </span>
      <span class="backup-summary">
        共 {{ entries.length }} 个备份<template v-if="totalSize !== null">
          · 合计 {{ formatSize(totalSize) }}</template
        >
      </span>
      <el-button
        class="backup-refresh"
        :icon="Refresh"
        :loading="loading"
        :disabled="deleting"
        @click="load"
      >
        刷新
      </el-button>
    </div>

    <el-table
      ref="tableRef"
      v-loading="loading"
      :data="entries"
      row-key="name"
      height="340"
      empty-text="该目录下没有匹配的备份"
      @row-click="onRowClick"
      @selection-change="onSelectionChange"
    >
      <el-table-column type="selection" width="46" />
      <el-table-column label="备份名称" min-width="320">
        <template #default="{ row }">
          <span class="mono backup-name" :title="row.path">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column label="备份时间" width="160">
        <template #default="{ row }">
          <span class="mono backup-time">{{ row.time_text }}</span>
        </template>
      </el-table-column>
      <el-table-column label="大小" width="110" align="right">
        <template #default="{ row }">
          <span class="mono dim">{{ formatSize(row.size_bytes) }}</span>
        </template>
      </el-table-column>
    </el-table>

    <template #footer>
      <div class="dialog-footer">
        <el-button @click="visible = false">关闭</el-button>
        <div class="dialog-footer__spacer" />
        <el-button
          type="danger"
          :disabled="!selectedNames.length || loading || deleting"
          :loading="deleting"
          @click="removeSelected"
        >
          删除所选{{ selectedNames.length ? ` (${selectedNames.length})` : '' }}
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.backup-hint {
  margin-bottom: 12px;
  font-family: var(--fb-mono);
  font-size: 11.5px;
  word-break: break-all;
}

.backup-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 0 10px;
}

.backup-summary {
  margin-left: auto;
  font-size: 11.5px;
  color: var(--fb-dim);
}

.backup-refresh.el-button {
  height: 28px;
}

.backup-name {
  display: block;
  overflow: hidden;
  color: #d5dcf5;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.backup-time {
  font-size: 11.5px;
  color: var(--fb-muted);
}
</style>
