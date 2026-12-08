import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildDeleteCommand,
  buildSpringbootPublishCommand,
  buildStaleUploadCleanup,
  buildVitePublishCommand,
  shellQuote,
} from '../server/shell.js'

test('shellQuote 把单引号转义成 POSIX 安全形式', () => {
  assert.equal(shellQuote('a b'), `'a b'`)
  assert.equal(shellQuote("a'b"), `'a'\\''b'`)
  assert.equal(shellQuote(''), `''`)
})

test('Spring Boot 发布命令：重名即停，切换失败回滚旧版本', () => {
  const command = buildSpringbootPublishCommand(
    '/opt/app/app.jar',
    '/opt/app/.app.jar.upload_abc',
    '/opt/app/app.jar.bak_20260101123045',
  )
  assert.match(command, /^set -e;/)
  assert.match(command, /exit 73/)
  assert.match(command, /moved=1/)
  assert.match(
    command,
    /mv -- '\/opt\/app\/app\.jar\.bak_20260101123045' '\/opt\/app\/app\.jar'/,
  )
  assert.match(command, /exit 1; fi$/)
})

test('Vite 发布命令：解压失败清理临时目录，切换失败回滚', () => {
  const command = buildVitePublishCommand(
    '/opt/site',
    '/opt/.site.upload_abc.zip',
    '/opt/.site.deploy_abc',
    '/opt/site.bak_20260101123045',
  )
  assert.match(command, /unzip -oq/)
  assert.match(command, /rm -rf -- '\/opt\/\.site\.deploy_abc'/)
  assert.match(command, /mv -- '\/opt\/site\.bak_20260101123045' '\/opt\/site'/)
  assert.match(command, /exit 73/)
})

test('备份删除命令逐个引用路径', () => {
  assert.equal(buildDeleteCommand(['/a', "/b'c"]), `rm -rf -- '/a' '/b'\\''c'`)
})

test('残留临时文件清理只给前缀加通配符', () => {
  assert.equal(
    buildStaleUploadCleanup(['/opt/app/.app.jar.upload_']),
    `rm -f -- '/opt/app/.app.jar.upload_'*`,
  )
  assert.equal(
    buildStaleUploadCleanup(['/opt/.site.deploy_'], { recursive: true }),
    `rm -rf -- '/opt/.site.deploy_'*`,
  )
})
