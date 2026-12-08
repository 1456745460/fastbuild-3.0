import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveRemoteDir } from '../server/remote-dir.js'

test('接受可定位的绝对目录并去掉尾部斜杠', () => {
  assert.equal(resolveRemoteDir('/opt/app'), '/opt/app')
  assert.equal(resolveRemoteDir('/opt/app/'), '/opt/app')
  assert.equal(resolveRemoteDir('  /opt/app  '), '/opt/app')
  assert.equal(resolveRemoteDir('/opt/a/../b'), '/opt/b')
})

test('拒绝空值、相对路径与 ~', () => {
  assert.throws(() => resolveRemoteDir(''), /不能为空/)
  assert.throws(() => resolveRemoteDir('app'), /必须是绝对路径/)
  assert.throws(() => resolveRemoteDir('~/app'), /不能使用 ~/)
})

test('拒绝根目录与向上引用', () => {
  assert.throws(() => resolveRemoteDir('/'), /具体目录/)
  assert.throws(() => resolveRemoteDir('/..'), /具体目录/)
  assert.throws(() => resolveRemoteDir('/.'), /具体目录/)
  assert.throws(() => resolveRemoteDir('../etc'), /必须是绝对路径/)
})
