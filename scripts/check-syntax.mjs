// 轻量语法门禁：不引入额外依赖，CI 与本地都能直接跑。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const roots = ['server', 'src', 'shared', 'scripts', 'test']
const files = []

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (/\.(js|mjs|cjs)$/.test(entry.name)) files.push(full)
  }
}

for (const root of roots) {
  if (!fs.existsSync(root)) continue
  if (fs.statSync(root).isDirectory()) walk(root)
}

let failed = 0
for (const file of files.sort()) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' })
  } catch (error) {
    failed += 1
    console.error(`✗ ${file}`)
    console.error(String(error.stderr || error.message))
  }
}

console.log(`语法检查：${files.length - failed}/${files.length} 个文件通过`)
process.exit(failed ? 1 : 0)
