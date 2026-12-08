import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BACKUP_TIMESTAMP_PATTERN,
  backupScopeMatches,
  buildDeletePlan,
  parseBackupTimestamp,
} from '../server/backup.js'

const fileScope = {
  directory: '/opt/app',
  targetName: 'app.jar',
  kind: 'file',
  relaxed: false,
}

test('兼容旧 12 位与新 14 位备份时间戳', () => {
  assert.equal(BACKUP_TIMESTAMP_PATTERN.test('app.jar.bak_202601011230'), true)
  assert.equal(BACKUP_TIMESTAMP_PATTERN.test('app.jar.bak_20260101123045'), true)
  assert.equal(BACKUP_TIMESTAMP_PATTERN.test('app.jar.bak_2026010112'), false)
  const minute = parseBackupTimestamp('app.jar.bak_202601011230')
  const second = parseBackupTimestamp('app.jar.bak_20260101123045')
  assert.equal(minute.getSeconds(), 0)
  assert.equal(second.getSeconds(), 45)
  assert.equal(parseBackupTimestamp('app.jar.bak_202602311230'), null)
})

test('备份匹配区分文件/目录与产物名', () => {
  assert.equal(backupScopeMatches(fileScope, 'app.jar.bak_20260101123045', false), true)
  assert.equal(backupScopeMatches(fileScope, 'app.jar.bak_20260101123045', true), false)
  assert.equal(backupScopeMatches(fileScope, 'other.jar.bak_20260101123045', false), false)
  assert.equal(backupScopeMatches(fileScope, 'app.jar.bak_bad', false), false)
  assert.equal(backupScopeMatches(fileScope, '../app.jar.bak_20260101123045', false), false)
})

test('删除计划拒绝越界与非法名字', () => {
  const plan = buildDeletePlan(fileScope, ['app.jar.bak_20260101123045'])
  assert.deepEqual(plan, ['/opt/app/app.jar.bak_20260101123045'])
  assert.throws(() => buildDeletePlan(fileScope, ['../app.jar.bak_20260101123045']))
  assert.throws(() => buildDeletePlan(fileScope, ['other.jar.bak_20260101123045']))
})
