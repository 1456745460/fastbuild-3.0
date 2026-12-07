<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { FolderOpened } from '@element-plus/icons-vue'
import { api } from '../../api/client.js'
import { pickDirectory } from '../../utils/pick.js'

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  project: { type: Object, default: null },
  servers: { type: Array, default: () => [] },
  jdkList: { type: Array, default: () => [] },
})
const emit = defineEmits(['update:modelValue', 'saved'])

const visible = computed({
  get: () => props.modelValue,
  set: (value) => emit('update:modelValue', value),
})

const formRef = ref(null)
const saving = ref(false)
const targets = ref([])
const scanning = ref(false)
let scanTimer = null

function emptyForm() {
  return {
    name: '',
    project_type: 'auto',
    project_dir: '',
    server_id: '',
    server_ip: '',
    server_port: '22',
    username: '',
    password: '',
    server_dir: '',
    startup_command: '',
    build_target: '',
    jdk_path: '',
  }
}

const form = reactive(emptyForm())

const rules = {
  name: [{ required: true, message: '项目名称不能为空', trigger: 'blur' }],
  project_dir: [{ required: true, message: '项目目录不能为空', trigger: 'blur' }],
  server_ip: [{ required: true, message: '服务器 IP 不能为空', trigger: 'blur' }],
  server_dir: [{ required: true, message: '服务器目录不能为空', trigger: 'blur' }],
}

const isEdit = computed(() => Boolean(props.project))
const title = computed(() => (isEdit.value ? '编辑项目' : '新增项目'))

const serverOptions = computed(() => [
  { label: '-- 手动输入 --', value: '' },
  ...props.servers.map((server) => ({
    label: `${server.name}  (${server.server_ip})`,
    value: server.id,
  })),
])

const jdkOptions = computed(() => {
  const options = [{ label: '使用系统默认', value: '' }]
  const seen = new Set([''])
  for (const jdk of props.jdkList) {
    options.push({ label: jdk, value: jdk })
    seen.add(jdk)
  }
  if (form.jdk_path && !seen.has(form.jdk_path)) {
    options.push({ label: form.jdk_path, value: form.jdk_path })
  }
  return options
})

const buildTargetOptions = computed(() => {
  const options = targets.value.map((target) => ({ label: target, value: target }))
  if (form.build_target && !targets.value.includes(form.build_target)) {
    options.push({ label: form.build_target, value: form.build_target })
  }
  return options
})

function fillForm(project) {
  Object.assign(form, emptyForm())
  if (!project) return
  Object.assign(form, {
    name: project.name || '',
    project_type: project.project_type || 'auto',
    project_dir: project.project_dir || '',
    server_id: project.server_id || '',
    server_ip: project.server_ip || '',
    server_port: String(project.server_port || 22),
    username: project.username || '',
    password: project.password || '',
    server_dir: project.server_dir || '',
    startup_command: project.startup_command || '',
    build_target: project.build_target || '',
    jdk_path: project.jdk_path || '',
  })
}

function matchServerId(project) {
  if (project.server_id && props.servers.some((server) => server.id === project.server_id)) {
    return project.server_id
  }
  const byIp = props.servers.find(
    (server) => server.server_ip === project.server_ip && server.username === project.username,
  )
  return byIp?.id || ''
}

function onServerSelected(serverId) {
  if (!serverId) return
  const server = props.servers.find((item) => item.id === serverId)
  if (!server) return
  form.server_ip = server.server_ip
  form.server_port = String(server.server_port)
  form.username = server.username
  form.password = server.password
}

async function browseDirectory() {
  try {
    const picked = await pickDirectory('选择项目目录')
    if (picked) form.project_dir = picked
  } catch (error) {
    ElMessage.error(error.message)
  }
}

function fallbackTargets(type) {
  if (type === 'springboot') return ['default']
  if (type === 'vite') return ['build']
  return []
}

async function refreshTargets() {
  const projectDir = form.project_dir.trim()
  const projectType = form.project_type
  if (!projectDir) {
    targets.value = fallbackTargets(projectType)
    return
  }
  scanning.value = true
  try {
    const data = await api.post('/projects/scan-targets', {
      projectDir,
      projectType,
    })
    targets.value = data.targets.length ? data.targets : fallbackTargets(projectType)
  } catch {
    targets.value = fallbackTargets(projectType)
  } finally {
    scanning.value = false
  }
  if (!form.build_target && targets.value.length) form.build_target = targets.value[0]
}

function queueTargetScan() {
  if (scanTimer) clearTimeout(scanTimer)
  scanTimer = setTimeout(refreshTargets, 320)
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    fillForm(props.project)
    if (props.project) form.server_id = matchServerId(props.project)
    targets.value = []
    refreshTargets()
  },
)

watch(() => form.project_type, queueTargetScan)
watch(() => form.project_dir, queueTargetScan)

async function save() {
  if (!formRef.value) return
  try {
    await formRef.value.validate()
  } catch {
    return
  }
  saving.value = true
  try {
    const payload = {
      ...form,
      server_port: Number.parseInt(form.server_port, 10) || 22,
    }
    if (isEdit.value) await api.put(`/projects/${props.project.id}`, payload)
    else await api.post('/projects', payload)
    ElMessage.success(isEdit.value ? '项目已保存' : '项目已创建')
    visible.value = false
    emit('saved')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    saving.value = false
  }
}

function close() {
  visible.value = false
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="title"
    width="720px"
    append-to-body
    :close-on-click-modal="false"
    destroy-on-close
  >
    <p class="dialog-subtitle">项目目录用于构建，服务器信息用于 SSH 发布；带 * 的字段为必填。</p>
    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="90px"
      label-position="left"
      require-asterisk-position="right"
      autocomplete="off"
      class="project-form"
    >
      <div class="form-group">
        <h4 class="form-group__title">基础信息</h4>
        <el-form-item label="项目名称" prop="name">
          <el-input v-model="form.name" placeholder="例如：订单服务" maxlength="80" autocomplete="off" />
        </el-form-item>
        <el-form-item label="项目类型">
          <el-select v-model="form.project_type" class="w-full">
            <el-option label="自动识别" value="auto" />
            <el-option label="Spring Boot" value="springboot" />
            <el-option label="Vite" value="vite" />
          </el-select>
        </el-form-item>
        <el-form-item label="项目目录" prop="project_dir">
          <div class="input-with-button">
            <el-input
              v-model="form.project_dir"
              placeholder="/Users/you/projects/demo"
              autocomplete="off"
              @blur="queueTargetScan"
            />
            <el-button :icon="FolderOpened" @click="browseDirectory">浏览</el-button>
          </div>
        </el-form-item>
      </div>

      <div class="form-group">
        <h4 class="form-group__title">部署服务器</h4>
        <el-form-item label="选择服务器">
          <el-select
            v-model="form.server_id"
            class="w-full"
            placeholder="从服务器列表选择，或手动填写"
            @change="onServerSelected"
          >
            <el-option
              v-for="option in serverOptions"
              :key="option.value || 'manual'"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
        <el-row :gutter="14">
          <el-col :span="16">
            <el-form-item label="IP 地址" prop="server_ip">
              <el-input v-model="form.server_ip" placeholder="192.168.1.100" autocomplete="off" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="端口" label-width="54px">
              <el-input v-model="form.server_port" placeholder="22" autocomplete="off" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="14">
          <el-col :span="12">
            <el-form-item label="用户名">
              <el-input v-model="form.username" placeholder="root" autocomplete="off" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="密码" label-width="54px">
              <el-input
                v-model="form.password"
                type="password"
                show-password
                placeholder="SSH 密码"
                autocomplete="new-password"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="服务器目录" prop="server_dir">
          <el-input v-model="form.server_dir" placeholder="Spring Boot 填 JAR 目录，Vite 填站点目录" autocomplete="off" />
        </el-form-item>
        <el-form-item label="启动命令">
          <el-input v-model="form.startup_command" placeholder="sh start.sh restart（可留空）" autocomplete="off" />
        </el-form-item>
      </div>

      <div class="form-group">
        <h4 class="form-group__title">构建信息</h4>
        <el-form-item label="构建目标">
          <el-select
            v-model="form.build_target"
            class="w-full"
            filterable
            allow-create
            default-first-option
            :loading="scanning"
            placeholder="Spring profile 或 npm script"
          >
            <el-option
              v-for="option in buildTargetOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <p class="hint-text">
            Spring Boot 为 application-*.yml 的 profile，Vite 为 package.json 中 build 开头的 npm script。
          </p>
        </el-form-item>
        <el-form-item label="JDK 路径">
          <el-select
            v-model="form.jdk_path"
            class="w-full"
            filterable
            allow-create
            placeholder="使用系统默认 JDK"
          >
            <el-option
              v-for="option in jdkOptions"
              :key="option.value || 'default'"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
          <p class="hint-text">仅 Spring Boot 构建使用；可在 JDK 页面扫描本机已安装的版本。</p>
        </el-form-item>
      </div>
    </el-form>

    <template #footer>
      <div class="dialog-footer">
        <div class="dialog-footer__spacer" />
        <el-button @click="close">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.project-form {
  max-height: min(62vh, 640px);
  overflow-y: auto;
  padding-right: 2px;
}
</style>
