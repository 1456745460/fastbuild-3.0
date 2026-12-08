import assert from 'node:assert/strict'
import test from 'node:test'
import { formatSize } from '../shared/format.js'

test('formatSize 覆盖空值、字节与常见单位', () => {
  assert.equal(formatSize(null), '-')
  assert.equal(formatSize(undefined), '-')
  assert.equal(formatSize('not-a-number'), '-')
  assert.equal(formatSize(0), '0 B')
  assert.equal(formatSize(1023), '1023 B')
  assert.equal(formatSize(1024), '1.0 KB')
  assert.equal(formatSize(1024 * 1024 * 3.5), '3.5 MB')
  assert.equal(formatSize(1024 ** 3 * 2), '2.0 GB')
})
