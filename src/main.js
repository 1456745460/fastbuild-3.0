import { createApp } from 'vue'
import {
  ElButton, ElCheckbox, ElCol, ElDialog, ElForm, ElFormItem, ElIcon, ElInput,
  ElLoading, ElMessage, ElMessageBox, ElOption, ElRadio, ElRow, ElSelect,
  ElTable, ElTableColumn, provideGlobalConfig,
} from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import './styles/theme.css'
import App from './App.vue'
import router from './router/index.js'

const app = createApp(App)
app.use(router)
provideGlobalConfig({ locale: zhCn }, app, true)
for (const component of [
  ElButton, ElCheckbox, ElCol, ElDialog, ElForm, ElFormItem, ElIcon, ElInput,
  ElLoading, ElMessage, ElMessageBox, ElOption, ElRadio, ElRow, ElSelect,
  ElTable, ElTableColumn,
]) {
  app.use(component)
}
app.mount('#app')
