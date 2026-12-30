<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { FolderOpened } from '@element-plus/icons-vue'
import PageHeader from '../components/PageHeader.vue'
import { api } from '../api/client.js'
import { loadMaven, store } from '../store.js'
import { pickDirectory, pickFile } from '../utils/pick.js'

const saving = ref(false)
const loading = ref(false)
const form = reactive({
  repo_dir: '',
  settings_file: '',
  mvn_command: '',
})

const dirty = computed(() => Object.keys(form).some((key) => form[key] !== (store.maven[key] || '')))

function fill(maven) {
  form.repo_dir = maven.repo_dir || ''
  form.settings_file = maven.settings_file || ''
  form.mvn_command = maven.mvn_command || ''
}

onMounted(async () => {
  loading.value = true
  try {
    fill(await loadMaven())
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    loading.value = false
  }
})

async function browseRepo() {
  try {
    const path = await pickDirectory('选择本地 Maven 仓库目录')
    if (path) form.repo_dir = path
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function browseSettings() {
  try {
    const path = await pickFile('选择 settings.xml', ['xml'])
    if (path) form.settings_file = path
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function browseMvn() {
  try {
    const path = await pickFile('选择 mvn 可执行文件')
    if (path) form.mvn_command = path
  } catch (error) {
    ElMessage.error(error.message)
  }
}

async function save() {
  saving.value = true
  try {
    const data = await api.put('/maven', { ...form })
    store.maven = data.maven
    fill(data.maven)
    ElMessage.success('Maven 配置已保存')
  } catch (error) {
    ElMessage.error(error.message)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="page" :data-prevent-idle-exit="dirty || saving || undefined">
    <PageHeader
      title="Maven 配置"
      description="配置全局 Maven 仓库、settings.xml 和 mvn 可执行文件"
    />

    <div class="page-body">
      <div class="maven-card panel" v-loading="loading">
        <h3 class="section-title maven-card__title">Maven 配置</h3>
        <el-form label-width="110px" label-position="right" class="maven-form">
          <el-form-item label="本地仓库目录">
            <div class="input-with-button">
              <el-input v-model="form.repo_dir" placeholder="/Users/you/maven" />
              <el-button :icon="FolderOpened" @click="browseRepo">浏览</el-button>
            </div>
          </el-form-item>
          <el-form-item label="settings.xml">
            <div class="input-with-button">
              <el-input
                v-model="form.settings_file"
                placeholder="/Users/you/maven_config/settings_aliyun.xml"
              />
              <el-button :icon="FolderOpened" @click="browseSettings">浏览</el-button>
            </div>
          </el-form-item>
          <el-form-item label="mvn 可执行文件">
            <div class="input-with-button">
              <el-input v-model="form.mvn_command" placeholder="/opt/homebrew/bin/mvn" />
              <el-button :icon="FolderOpened" @click="browseMvn">浏览</el-button>
            </div>
          </el-form-item>
        </el-form>
        <p class="hint-text">
          这里的配置会作为所有项目的默认 Maven 配置；项目级配置可覆盖这里的值。留空时按
          ~/maven、~/maven_config/settings_aliyun.xml 与 PATH 自动探测。
        </p>
        <div class="maven-actions">
          <el-button type="primary" :loading="saving" @click="save">保存</el-button>
        </div>
      </div>

      <div class="maven-note">
        <span class="maven-note__mark">i</span>
        <span>本地仓库路径用于加速依赖下载；settings.xml 可配置私服镜像；mvn 路径用于指定特定版本的 Maven。</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.maven-card {
  padding: 22px 24px 18px;
  max-width: 880px;
}

.maven-card__title {
  margin-bottom: 18px;
}

.maven-form {
  max-width: 760px;
}

.maven-form :deep(.el-form-item) {
  margin-bottom: 16px;
}

.maven-form :deep(.el-form-item__label) {
  font-size: 12.5px;
}

.maven-actions {
  display: flex;
  justify-content: flex-end;
  padding-top: 6px;
}

.maven-note {
  display: flex;
  gap: 9px;
  max-width: 880px;
  padding: 12px 16px;
  border: 1px solid #26263a;
  border-radius: 10px;
  background: rgba(24, 24, 37, 0.5);
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--fb-dim);
}

.maven-note__mark {
  display: inline-grid;
  width: 16px;
  height: 16px;
  flex: 0 0 16px;
  place-items: center;
  margin-top: 1px;
  border-radius: 50%;
  background: rgba(137, 180, 250, 0.14);
  color: var(--fb-blue);
  font-family: Georgia, serif;
  font-size: 10px;
  font-style: italic;
}
</style>
