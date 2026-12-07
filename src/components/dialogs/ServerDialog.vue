<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { api } from '../../api/client.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  server: { type: Object, default: null },
})
const emit = defineEmits(['update:modelValue', 'saved'])

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})

const formRef = ref(null)
const saving = ref(false)
const testing = ref(false)
const testStatus = ref({ tone: '', text: '' })

const form = reactive({
  name: '',
  server_ip: '',
  server_port: '22',
  username: '',
  password: '',
})

const rules = {
  name: [{ required: true, message: '名称不能为空', trigger: 'blur' }],
  server_ip: [{ required: true, message: 'IP 地址不能为空', trigger: 'blur' }],
  username: [{ required: true, message: '用户名不能为空', trigger: 'blur' }],
}

const isEdit = computed(() => Boolean(props.server))
const title = computed(() => (isEdit.value ? '编辑服务器' : '新增服务器'))

function fillForm(server) {
  Object.assign(form, {
    name: server?.name || '',
    server_ip: server?.server_ip || '',
    server_port: String(server?.server_port || 22),
    username: server?.username || '',
    password: server?.password || '',
  })
  testStatus.value = { tone: '', text: '' }
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) fillForm(props.server)
  },
)

function payload() {
  return {
    ...form,
    server_port: Number.parseInt(form.server_port, 10) || 22,
  }
}

async function testConnection() {
  if (testing.value) return
  if (!form.server_ip.trim() || !form.username.trim()) {
    testStatus.value = { tone: 'warning', text: '请先填写 IP 地址和用户名' }
    return
  }
  testing.value = true
  testStatus.value = { tone: 'warning', text: '测试中...' }
  try {
    const data = await api.post('/servers/test', payload())
    testStatus.value = data.ok
      ? { tone: 'success', text: `✓ ${data.message}` }
      : { tone: 'danger', text: `✗ ${data.message}` }
  } catch (error) {
    testStatus.value = { tone: 'danger', text: `✗ ${error.message}` }
  } finally {
    testing.value = false
  }
}

async function save() {
  if (!formRef.value) return
  try {
    await formRef.value.validate()
  } catch {
    return
  }
  saving.value = true
  try {
    if (isEdit.value) await api.put(`/servers/${props.server.id}`, payload())
    else await api.post('/servers', payload())
    ElMessage.success(isEdit.value ? '服务器已保存' : '服务器已创建')
    visible.value = false
    emit('saved')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="title"
    width="480px"
    append-to-body
    :close-on-click-modal="false"
    destroy-on-close
  >
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="80px"
      label-position="left"
      require-asterisk-position="right"
      autocomplete="off"
    >
      <el-form-item label="名称" prop="name">
        <el-input v-model="form.name" placeholder="如：生产服务器-01" maxlength="60" autocomplete="off" />
      </el-form-item>
      <el-form-item label="IP 地址" prop="server_ip">
        <el-input v-model="form.server_ip" placeholder="192.168.1.100" autocomplete="off" />
      </el-form-item>
      <el-form-item label="端口">
        <el-input v-model="form.server_port" placeholder="22" style="width: 140px" autocomplete="off" />
      </el-form-item>
      <el-form-item label="用户名" prop="username">
        <el-input v-model="form.username" placeholder="root" autocomplete="off" />
      </el-form-item>
      <el-form-item label="密码">
        <el-input
          v-model="form.password"
          type="password"
          show-password
          placeholder="SSH 密码"
          autocomplete="new-password"
        />
      </el-form-item>
    </el-form>

    <div class="test-row">
      <el-button :loading="testing" @click="testConnection">测试连接</el-button>
      <span
        v-if="testStatus.text"
        class="status-text"
        :class="testStatus.tone ? `status-text--${testStatus.tone}` : ''"
      >
        {{ testStatus.text }}
      </span>
    </div>

    <template #footer>
      <div class="dialog-footer">
        <div class="dialog-footer__spacer" />
        <el-button @click="visible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.test-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding-left: 92px;
}
</style>
