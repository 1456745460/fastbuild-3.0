<script setup>
import { computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import PageHeader from '../components/PageHeader.vue'
import { scanJdk, store } from '../store.js'

const scanning = computed(() => store.jdkScan.running)
const jdkList = computed(() => store.jdkList)
const jdkRows = computed(() => jdkList.value.map((path) => ({ path })))
const progress = computed(() => {
  const scan = store.jdkScan
  if (!scan.total) return 0
  return Math.min(100, Math.round((scan.current / scan.total) * 100))
})

const countText = computed(() => {
  if (!store.jdkScanned) return '尚未完成扫描'
  return jdkList.value.length
    ? `共检测到 ${jdkList.value.length} 个 JDK`
    : '未检测到任何 JDK'
})

function formatIndex(index) {
  return String(index + 1).padStart(2, '0')
}

async function startScan() {
  if (scanning.value) return
  try {
    await scanJdk()
    ElMessage.success(`扫描完成，共检测到 ${store.jdkList.length} 个 JDK`)
  } catch (error) {
    ElMessage.error(error.message)
  }
}

onMounted(() => {
  if (!store.jdkScanned) startScan()
})
</script>

<template>
  <div class="page">
    <PageHeader title="JDK 管理" description="扫描并管理本机安装的 JDK 版本">
      <el-button
        type="primary"
        :icon="Refresh"
        :loading="scanning"
        @click="startScan"
      >
        {{ scanning ? '扫描中...' : jdkList.length ? '重新扫描' : '扫描 JDK' }}
      </el-button>
    </PageHeader>

    <div class="page-body">
      <div class="scan-panel panel panel--soft">
        <div class="scan-panel__head">
          <span class="scan-panel__message">
            {{ scanning ? store.jdkScan.message || '正在扫描 JDK...' : '扫描结果供项目配置选择使用' }}
          </span>
          <span v-if="scanning && store.jdkScan.total" class="scan-panel__count mono">
            {{ store.jdkScan.current }} / {{ store.jdkScan.total }}
          </span>
        </div>
        <div v-if="scanning" class="progress-track">
          <div
            class="progress-fill"
            :class="{ 'is-indeterminate': scanning && !store.jdkScan.total }"
            :style="{ width: `${progress}%` }"
          />
        </div>
      </div>

      <div class="jdk-note">
        点击「扫描 JDK」自动检测本机安装的所有 JDK：JAVA_HOME、PATH、常见安装目录以及系统
        JDK 列表都会检查；扫描结果可在项目配置时选择使用。
      </div>

      <div class="table-card">
        <el-table
          :data="jdkRows"
          row-key="path"
          height="100%"
          :empty-text="scanning ? '正在扫描 JDK...' : '未检测到任何 JDK'"
          style="width: 100%"
        >
          <el-table-column label="JDK 路径" min-width="520">
            <template #default="{ row, $index }">
              <div class="jdk-row">
                <span class="jdk-index mono">{{ formatIndex($index) }}</span>
                <span class="jdk-path">{{ row.path }}</span>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <div class="jdk-count">
        <template v-if="jdkList.length">
          共检测到 <strong>{{ jdkList.length }}</strong> 个 JDK
        </template>
        <template v-else>{{ countText }}</template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.scan-panel,
.jdk-note,
.jdk-count {
  flex-shrink: 0;
}

.scan-panel {
  padding: 14px 18px 16px;
}

.scan-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 9px;
}

.scan-panel__message {
  font-size: 12px;
  color: var(--fb-muted);
}

.scan-panel__count {
  font-size: 11.5px;
  color: var(--fb-accent);
}

.jdk-note {
  font-size: 12px;
  line-height: 1.7;
  color: var(--fb-dim);
}

.jdk-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.jdk-index {
  display: inline-grid;
  width: 26px;
  height: 22px;
  place-items: center;
  border-radius: 5px;
  background: rgba(49, 50, 68, 0.5);
  color: var(--fb-dim);
  font-size: 10.5px;
}

:deep(.el-table td.el-table__cell) {
  height: 44px;
}

.jdk-count {
  font-size: 11.5px;
  color: var(--fb-dim);
}

.jdk-count strong {
  color: var(--fb-accent);
  font-weight: 600;
}
</style>
