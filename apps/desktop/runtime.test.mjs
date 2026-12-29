import assert from 'node:assert/strict'
import test from 'node:test'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { startupTarget, workspaceTarget, originOf, stopServer } from './runtime.mjs'

test('退出时未发完 HTTP 请求的窗口不会阻塞本机服务关闭', { timeout: 3000 }, async t => {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const accepted = once(server, 'connection')
  const client = createConnection(server.address().port, '127.0.0.1')
  t.after(() => { client.destroy(); server.close() })
  const [socket] = await accepted
  client.write('GET / HTTP/1.1\r\n')
  await once(socket, 'data')
  await stopServer(server)
  assert.equal(socket.destroyed, true)
})

test('工作区按显式启动参数、用户选择、本机顺序恢复，不探测其他站点', () => {
  const local = { kind: 'local' }
  const remote = { kind: 'remote', origin: 'https://studio.example.com' }
  assert.deepEqual(startupTarget(null, {}), local)
  assert.deepEqual(startupTarget(remote, {}), remote)
  assert.deepEqual(startupTarget(remote, { MANMU_STANDALONE: '1' }), local)
  assert.deepEqual(startupTarget(local, { MANMU_SERVER_URL: remote.origin + '/' }), remote)
  assert.throws(() => startupTarget(local, { MANMU_SERVER_URL: 'not a URL' }))
})

test('只接受本机 HTTP 或 HTTPS 根地址，持久化时不保留多余字段', () => {
  assert.equal(originOf('http://[::1]:4319/'), 'http://[::1]:4319')
  assert.equal(originOf('http://localhost:46381/'), 'http://localhost:46381')
  assert.deepEqual(workspaceTarget({ kind: 'local', origin: 'https://unused.test' }), { kind: 'local' })
  assert.deepEqual(workspaceTarget({ kind: 'remote', origin: 'https://STUDIO.test:443/', extra: true }),
    { kind: 'remote', origin: 'https://studio.test' })
  for (const origin of ['file:///tmp/', 'http://studio.test', 'https://demo:pass@studio.test',
    'https://studio.test/page', 'https://studio.test/?token=secret', 'https://studio.test/#hash']) {
    assert.throws(() => workspaceTarget({ kind: 'remote', origin }))
  }
  assert.throws(() => workspaceTarget({ kind: 'other' }))
})
