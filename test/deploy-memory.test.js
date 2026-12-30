import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { DeploySession } from '../server/deploy-manager.js'
import { readLogLines } from '../server/log-lines.js'

function replay(session, lastId = 0) {
  const chunks = []
  session.subscribe({ headers: { 'last-event-id': String(lastId) } }, {
    writeHead() {},
    write(chunk) { chunks.push(chunk) },
    end() {},
  })
  return chunks.join('')
}

test('长部署只回放最近 2000 行、最新进度和结束状态，支持按序号续传', async () => {
  const session = new DeploySession({ project: {}, maven: {} })
  const selection = session.requestArtifact(['a.jar', 'b.jar'])
  session.respondArtifact('b.jar')
  assert.equal(await selection, 'b.jar')
  for (let i = 0; i < 5000; i++) {
    session.service.log(String(i))
    session.service.progress(i, 5000, 'upload')
  }
  session.service.progress(5000, 5000, 'upload')
  const lastId = session.seq
  session.finish('success', '完成')
  const output = replay(session)
  assert.equal(output.match(/event: log/g).length, 2000)
  assert.doesNotMatch(output, /"line":"2999"|event: artifact-request/)
  assert.match(output, /"line":"3000"/)
  assert.equal(output.match(/event: progress/g).length, 1)
  assert.match(output, /"current":5000/)
  assert.match(output, /event: done/)
  const resumed = replay(session, lastId)
  assert.doesNotMatch(resumed, /event: log|event: progress/)
  assert.match(resumed, /event: done/)
})

test('长日志先触发字符容量限制，仍保留最后一行', () => {
  const session = new DeploySession({ project: {}, maven: {} })
  for (let i = 0; i < 500; i++) session.service.log('字'.repeat(16384))
  session.service.log('最后一行')
  assert.equal(session.logs.items.length, 64)
  assert.equal(session.logs.items.at(-1).data.line, '最后一行')
  assert.ok(session.logs.chars <= 1024 * 1024)
})

test('无换行的输出按块释放，跨块的 UTF-8 和代理对保持完整', () => {
  const stream = new PassThrough()
  const lines = []
  const flush = readLogLines(stream, (line) => lines.push(line))
  const text = 'a'.repeat(16383) + '🚀中文' + 'b'.repeat(32000)
  const bytes = Buffer.from(text)
  stream.write(bytes.subarray(0, 16384))
  stream.write(bytes.subarray(16384))
  assert.ok(lines.length > 0)
  stream.end('\r\n末行')
  flush()
  assert.equal(lines.pop(), '末行')
  assert.ok(lines.every((line) => line.length <= 16384))
  assert.equal(lines.join(''), text)
})
