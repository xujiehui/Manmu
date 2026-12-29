import { lookup } from 'node:dns/promises'
import ipaddr from 'ipaddr.js'
import { Agent } from 'undici'

function publicAddress({ address }) {
  const ip = ipaddr.parse(address)
  if (ip.range() !== 'unicast') return false
  if (ip.kind() === 'ipv4') return !ip.match(ipaddr.parse('192.0.0.0'), 24)
  return ip.match(ipaddr.parse('2000::'), 3) &&
    !['2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20'].some(net => ip.match(ipaddr.parseCIDR(net)))
}

async function destination(url) {
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw Error('仅支持公网 HTTPS')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = await lookup(host, { all: true, order: 'ipv4first' })
  if (!addresses.length || !addresses.every(publicAddress)) throw Error('仅支持公网地址')
  return addresses[0]
}

export async function validateBaseUrl(value) {
  const url = new URL(value)
  if (url.search || url.href.includes('?') || url.href.includes('#')) throw Error('服务地址不能包含查询参数或片段')
  await destination(url)
  url.pathname = url.pathname.replace(/\/*$/, '/')
  return url.href
}

// Resolve on every request, then pin the checked address without changing TLS hostname verification.
export async function publicFetch(value, options = {}) {
  const url = new URL(value)
  const { address, family } = await destination(url)
  const dispatcher = new Agent({
    connect: { family, lookup: (_name, _options, done) => done(null, address, family) },
    maxResponseSize: 256 * 1024 * 1024,
  })
  try {
    return await fetch(url, { ...options, dispatcher, redirect: 'error' })
  } finally {
    // close() waits for the caller to consume the response body.
    void dispatcher.close().catch(() => {})
  }
}
