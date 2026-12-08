// 将 Node 服务打包为 Tauri sidecar：esbuild 单文件 → Node SEA → ad-hoc 签名。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const root = process.cwd()
const workDir = path.join(root, 'dist-sidecar')
const binariesDir = path.join(root, 'src-tauri', 'binaries')
const blobPath = path.join(workDir, 'sea-prep.blob')

fs.rmSync(workDir, { recursive: true, force: true })
fs.mkdirSync(workDir, { recursive: true })
fs.mkdirSync(binariesDir, { recursive: true })

const tripleOutput = execFileSync('rustc', ['-vV'], { encoding: 'utf8' })
const triple = tripleOutput.match(/^host:\s*(\S+)$/m)?.[1]
if (!triple) throw new Error('无法从 rustc -vV 解析 target triple')

const target = path.join(binariesDir, `fastbuild-server-${triple}`)
const entry = path.join(workDir, 'server.cjs')

// ssh2 的可选原生加速模块在 SEA 中不可用，统一替换为空实现回退到纯 JS。
const optionalNative = {
  name: 'optional-native',
  setup(builder) {
    builder.onResolve({ filter: /(\.node$|^cpu-features$)/ }, (args) => ({
      path: args.path,
      namespace: 'optional-native-stub',
    }))
    builder.onLoad({ filter: /.*/, namespace: 'optional-native-stub' }, () => ({
      contents: 'module.exports = {}',
      loader: 'js',
    }))
  },
}

// esbuild 的语法目标与当前运行的 Node 保持一致，避免 Node 20/22 上用到未降级的新语法。
const nodeTarget = `node${process.versions.node.split('.')[0]}`

console.log('[sidecar] esbuild 打包服务…')
await build({
  entryPoints: [path.join(root, 'server', 'index.js')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: nodeTarget,
  outfile: entry,
  plugins: [optionalNative],
  legalComments: 'none',
  logLevel: 'warning',
})

const seaConfig = {
  main: entry,
  output: blobPath,
  disableExperimentalSEAWarning: true,
}
fs.writeFileSync(path.join(workDir, 'sea-config.json'), JSON.stringify(seaConfig, null, 2))

console.log('[sidecar] 生成 SEA blob…')
execFileSync(process.execPath, ['--experimental-sea-config', path.join(workDir, 'sea-config.json')], {
  cwd: root,
  stdio: 'inherit',
})

console.log(`[sidecar] 复制 Node 运行时 → ${path.relative(root, target)}`)
fs.copyFileSync(process.execPath, target)
fs.chmodSync(target, 0o755)

const postject = path.join(
  root,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'postject.cmd' : 'postject',
)
const postjectArgs = [
  target,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
]
if (process.platform === 'darwin') postjectArgs.push('--macho-segment-name', 'NODE_SEA')
console.log('[sidecar] 注入 SEA blob…')
execFileSync(postject, postjectArgs, { stdio: 'inherit' })

if (process.platform === 'darwin') {
  console.log('[sidecar] ad-hoc 签名…')
  execFileSync('codesign', ['--sign', '-', target], { stdio: 'inherit' })
}

console.log(`[sidecar] 完成：${target}`)
