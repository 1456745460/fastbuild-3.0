<script setup>
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Plus } from '@element-plus/icons-vue'
import PageHeader from '../components/PageHeader.vue'
import ServerDialog from '../components/dialogs/ServerDialog.vue'
import { api } from '../api/client.js'
import { loadServers, store } from '../store.js'

const loading = ref(false)
const dialogVisible = ref(false)
const editingServer = ref(null)

async function refresh() {
  loading.value = true
  try {
    await loadServers()
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    loading.value = false
  }
}

onMounted(refresh)

function openCreate() {
  editingServer.value = null
  dialogVisible.value = true
}

function openEdit(server) {
  editingServer.value = server
  dialogVisible.value = true
}

async function onSaved() {
  await loadServers()
}

async function remove(server) {
  try {
    await ElMessageBox.confirm(`确定要删除服务器「${server.name}」吗？`, '确认删除', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
      autofocus: false,
    })
  } catch {
    return
  }
  try {
    const data = await api.delete(`/servers/${server.id}`)
    store.servers = data.servers
    ElMessage.success('服务器已删除')
  } catch (error) {
    ElMessage.error(error.message)
  }
}
</script>

<template>
  <div class="page" :data-prevent-idle-exit="dialogVisible || undefined">
    <PageHeader title="服务器管理" description="管理 SSH 服务器连接信息">
      <el-button type="primary" :icon="Plus" @click="openCreate">新增服务器</el-button>
    </PageHeader>

    <div class="page-body">
      <div class="table-card">
        <el-table
          v-loading="loading"
          :data="store.servers"
          row-key="id"
          height="100%"
          empty-text="暂无服务器，点击右上角新增服务器"
          style="width: 100%"
        >
          <el-table-column label="名称" min-width="200">
            <template #default="{ row }">
              <span class="table-main">{{ row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column label="IP 地址" width="200">
            <template #default="{ row }">
              <span class="table-path">{{ row.server_ip }}</span>
            </template>
          </el-table-column>
          <el-table-column label="端口" width="120">
            <template #default="{ row }">
              <span class="table-path">{{ row.server_port }}</span>
            </template>
          </el-table-column>
          <el-table-column label="用户名" min-width="160">
            <template #default="{ row }">
              <span class="table-main">{{ row.username }}</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="184" fixed="right">
            <template #default="{ row }">
              <div class="row-actions">
                <el-button @click="openEdit(row)">编辑</el-button>
                <el-button type="danger" @click="remove(row)">删除</el-button>
              </div>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </div>

    <ServerDialog v-model="dialogVisible" :server="editingServer" @saved="onSaved" />
  </div>
</template>
