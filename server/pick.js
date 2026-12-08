import { execFile } from 'node:child_process'

function appleScriptString(value) {
  return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

function powershellString(value) {
  return `'${String(value).replaceAll("'", "''")}'`
}

function runTool(file, args, timeout = 300000) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, encoding: 'utf8' }, (error, stdout) => {
      if (error) {
        resolve({ path: null, canceled: true })
        return
      }
      const path = String(stdout || '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .pop()
      resolve({ path: path || null, canceled: !path })
    })
  })
}

// 系统对话框是模态的：串行化请求，避免多个页面/重试同时弹出多个对话框。
let pickChain = Promise.resolve()
function serialize(task) {
  const run = pickChain.then(task, task)
  pickChain = run.catch(() => {})
  return run
}

function normalizePickedPath(value) {
  if (!value) return null
  if (value.length > 1 && value.endsWith('/')) return value.replace(/\/+$/, '')
  return value
}

export function pickDirectory(prompt = '选择目录') {
  return serialize(() => pickDirectoryOnce(prompt))
}

async function pickDirectoryOnce(prompt) {
  if (process.platform === 'darwin') {
    const script = `POSIX path of (choose folder with prompt ${appleScriptString(prompt)})`
    const result = await runTool('osascript', ['-e', script])
    return { path: normalizePickedPath(result.path), canceled: result.canceled }
  }
  if (process.platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      `$d.Description = ${powershellString(prompt)}`,
      "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath }",
    ].join('; ')
    const result = await runTool('powershell', ['-NoProfile', '-STA', '-Command', script])
    return { path: normalizePickedPath(result.path), canceled: result.canceled }
  }
  const result = await runTool('zenity', ['--file-selection', '--directory', '--title', prompt])
  return { path: normalizePickedPath(result.path), canceled: result.canceled }
}

export function pickFile(prompt = '选择文件', filters = []) {
  return serialize(() => pickFileOnce(prompt, filters))
}

async function pickFileOnce(prompt, filters) {
  if (process.platform === 'darwin') {
    const typeClause = filters.length
      ? ` of type {${filters.map((filter) => appleScriptString(filter)).join(', ')}}`
      : ''
    const script = `POSIX path of (choose file with prompt ${appleScriptString(prompt)}${typeClause})`
    const result = await runTool('osascript', ['-e', script])
    return { path: normalizePickedPath(result.path), canceled: result.canceled }
  }
  if (process.platform === 'win32') {
    const filterText = filters.length
      ? filters.map((filter) => `${filter} (*.${filter})|*.${filter}`).join('|')
      : '所有文件|*.*'
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.OpenFileDialog',
      `$d.Filter = ${powershellString(filterText)}`,
      "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.FileName }",
    ].join('; ')
    const result = await runTool('powershell', ['-NoProfile', '-STA', '-Command', script])
    return { path: normalizePickedPath(result.path), canceled: result.canceled }
  }
  const args = ['--file-selection', '--title', prompt]
  if (filters.length) args.push(`--file-filter=${filters.join(' ')}`)
  const result = await runTool('zenity', args)
  return { path: normalizePickedPath(result.path), canceled: result.canceled }
}
