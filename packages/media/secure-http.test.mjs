import assert from 'node:assert/strict'
import test from 'node:test'
import { publicFetch, validateBaseUrl } from './secure-http.mjs'

test('Custom model endpoints require public HTTPS, including normalized IP addresses', async () => {
  for (const host of ['127.0.0.1', '2130706433', '0x7f000001', '0.0.0.0', '172.16.1.1', '192.168.0.1',
    '10.0.0.1', '100.64.0.1', '169.254.169.254', '[::1]', '[::ffff:127.0.0.1]', '[fc00::1]', '[fe80::1]']) {
    await assert.rejects(validateBaseUrl('https://' + host + '/v1'), /公网/)
  }
  await assert.rejects(publicFetch('https://127.1/result.mp4'), /公网/)
  for (const url of ['http://8.8.8.8', 'https://key@8.8.8.8', 'https://8.8.8.8/v1?k=x', 'https://8.8.8.8/v1#x'])
    await assert.rejects(validateBaseUrl(url))
  assert.equal(await validateBaseUrl('https://8.8.8.8/v1'), 'https://8.8.8.8/v1/')
  assert.equal(await validateBaseUrl('https://[2606:4700:4700::1111]'), 'https://[2606:4700:4700::1111]/')
})
