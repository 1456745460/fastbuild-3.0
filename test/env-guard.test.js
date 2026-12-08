import assert from 'node:assert/strict'
import test from 'node:test'
import { isProductionName } from '../server/env-guard.js'

test('中文关键字按子串匹配', () => {
  assert.equal(isProductionName('订单生产环境'), true)
  assert.equal(isProductionName('外网网关'), true)
  assert.equal(isProductionName('线上服务'), true)
})

test('英文 prd/prod 按词边界匹配，避免误报', () => {
  assert.equal(isProductionName('prod-api'), true)
  assert.equal(isProductionName('PRD'), true)
  assert.equal(isProductionName('spring-prod'), true)
  assert.equal(isProductionName('prdxyz'), false)
  assert.equal(isProductionName('普通项目'), false)
  assert.equal(isProductionName(''), false)
})
