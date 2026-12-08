import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { scanBuildTargets } from '../server/detector.js'

async function withTempProject(run) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fb-scan-'))
  try {
    await run(directory)
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true })
  }
}

test('扫描 Spring profile：跳过 target，保留 default', async () => {
  await withTempProject(async (directory) => {
    await fs.promises.writeFile(path.join(directory, 'pom.xml'), '<project/>')
    await fs.promises.mkdir(path.join(directory, 'src/main/resources'), { recursive: true })
    await fs.promises.writeFile(
      path.join(directory, 'src/main/resources/application-prod.yml'),
      'a: 1',
    )
    await fs.promises.mkdir(path.join(directory, 'target/classes'), { recursive: true })
    await fs.promises.writeFile(
      path.join(directory, 'target/classes/application-bogus.yml'),
      'a: 1',
    )
    assert.deepEqual(await scanBuildTargets(directory, 'auto'), ['default', 'prod'])
  })
})

test('扫描 npm build 脚本并过滤其它脚本', async () => {
  await withTempProject(async (directory) => {
    await fs.promises.writeFile(
      path.join(directory, 'package.json'),
      JSON.stringify({ scripts: { dev: 'vite', 'build:test': 'vite build --mode test', build: 'vite build' } }),
    )
    assert.deepEqual(await scanBuildTargets(directory, 'auto'), ['build', 'build:test'])
  })
})

test('没有 package.json 的 Vite 项目回落到 build', async () => {
  await withTempProject(async (directory) => {
    await fs.promises.writeFile(path.join(directory, 'package.json'), '{ broken')
    assert.deepEqual(await scanBuildTargets(directory, 'vite'), ['build'])
  })
})
