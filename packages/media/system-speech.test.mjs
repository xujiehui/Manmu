import test from 'node:test'
import assert from 'node:assert/strict'
import { checkModels, generate } from './providers.mjs'
import { probeSpeech, synthesize } from './system-speech.mjs'
import { isLocalVoice } from '@manmu/core'

test('unavailable system voices never fall back to a billed voice', async () => {
  assert.equal(isLocalVoice('Tingting'), true)
  assert.equal(isLocalVoice('Microsoft Huihui Desktop'), true)
  assert.equal(isLocalVoice('alloy'), false)
  const linux = await probeSpeech('linux')
  assert.equal(linux.available, false)
  const noWindows = await probeSpeech('win32', async () => '[]')
  assert.equal(noWindows.available, false)
  const mac = await probeSpeech(
    'darwin',
    async () => 'Bad News     en_US   # Hello\nTingting   zh_CN    # 你好\n',
  )
  assert.deepEqual(
    mac.voices.map((v) => v.id),
    ['Tingting', 'Bad News'],
  )
  await assert.rejects(synthesize({ voice: 'absent' }, 'darwin', mac.voices), /没有所选系统音色/)
  await assert.rejects(
    generate({
      kind: 'speech',
      outputDir: '.',
      apiKey: 'test-key',
      payload: { voice: 'Tingting', prompt: 'hello' },
    }),
    /不支持的云端配音音色/,
  )
})

test('Windows voices are selected by installed name and command input is separate from dialog', async () => {
  const name = 'Microsoft Huihui Desktop'
  const info = await probeSpeech('win32', async () => JSON.stringify([{ name, locale: 'zh-CN' }]))
  assert.deepEqual(info.voices, [{ name, id: name, locale: 'zh-CN' }])
  const prompt = '片段 1：\n“Hello!” $args'
  await synthesize(
    { prompt, voice: name, speed: 1, file: 'output.wav' },
    'win32',
    info.voices,
    async (file, args, input) => {
      assert.match(file, /powershell\.exe$/i)
      assert.ok(!args.join(' ').includes(prompt))
      assert.ok(!args.join(' ').includes(name))
      assert.deepEqual(JSON.parse(input), { name, rate: 0, text: prompt, file: 'output.wav' })
    },
  )
})

test('connection failure is classified without reflecting vendor messages or credentials', async (t) => {
  let reply
  t.mock.method(globalThis, 'fetch', async () => reply())
  for (const [status, code] of [
    [400, 'invalid_request'],
    [401, 'authentication'],
    [403, 'permission'],
    [404, 'unavailable'],
    [429, 'rate_limit'],
    [503, 'provider'],
  ]) {
    reply = () => Response.json({ message: 'secret' }, { status })
    await assert.rejects(
      checkModels('openai', 'secret'),
      (e) => e.code === code && !e.message.includes('secret'),
    )
  }
  reply = () => {
    throw new TypeError('secret')
  }
  await assert.rejects(
    checkModels('gemini', 'secret'),
    (e) => e.code === 'network' && !e.message.includes('secret'),
  )
  reply = () => {
    throw new DOMException('secret', 'TimeoutError')
  }
  await assert.rejects(
    checkModels('gemini', 'secret'),
    (e) => e.code === 'timeout' && !e.message.includes('secret'),
  )
  reply = () => Response.json({ secret: true })
  await assert.rejects(checkModels('openai', 'secret'), (e) => e.code === 'invalid_response')
})
