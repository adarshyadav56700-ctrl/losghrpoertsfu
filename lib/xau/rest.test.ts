import assert from 'node:assert/strict'
import { test } from 'node:test'
import { okxGet, OkxError } from './rest'

test('transient OKX timeout retries the real endpoint and uses its response', async () => {
  const original = globalThis.fetch
  let attempts = 0
  globalThis.fetch = async () => {
    if (++attempts === 1) throw new DOMException('timed out', 'TimeoutError')
    return new Response(JSON.stringify({ code: '0', data: [{ ts: '123456' }] }), { status: 200 })
  }
  try {
    assert.deepEqual(await okxGet<{ ts: string }>('public/time', 'time'), [{ ts: '123456' }])
    assert.equal(attempts, 2)
  } finally {
    globalThis.fetch = original
  }
})

test('optional OKX timeout returns an endpoint-specific error without inventing data', async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => { throw new DOMException('timed out', 'TimeoutError') }
  try {
    await assert.rejects(okxGet('public/open-interest?instType=SWAP', 'open-interest', false), (err: unknown) =>
      err instanceof OkxError && /timeout on public\/open-interest after 2 attempts/.test(err.message))
  } finally {
    globalThis.fetch = original
  }
})

test('mandatory time and instrument metadata use fixed same-origin OKX routes', async () => {
  const original = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = async input => {
    urls.push(String(input))
    return new Response(JSON.stringify({ code: '0', data: [{ ts: '1798249028273' }] }), { status: 200 })
  }
  try {
    assert.deepEqual(await okxGet<{ ts: string }>('public/time', 'time'), [{ ts: '1798249028273' }])
    assert.deepEqual(await okxGet<{ ts: string }>('public/instruments?instType=SWAP&instId=XAU-USDT-SWAP', 'instruments'), [{ ts: '1798249028273' }])
    assert.deepEqual(urls, ['/api/okx/time', '/api/okx/instruments'])
  } finally {
    globalThis.fetch = original
  }
})

test('optional snapshots use fixed same-origin OKX routes and retain exchange responses', async () => {
  const original = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = async input => {
    urls.push(String(input))
    return new Response(JSON.stringify({ code: '0', data: [{ ts: '1798249028273' }] }), { status: 200 })
  }
  try {
    const oi = await okxGet<{ ts: string }>('public/open-interest?instType=SWAP&instId=XAU-USDT-SWAP', 'open-interest', false)
    const trades = await okxGet<{ ts: string }>('market/trades?instId=XAU-USDT-SWAP&limit=500', 'trades', false)
    assert.deepEqual(urls, ['/api/okx/open-interest', '/api/okx/trades'])
    assert.deepEqual(oi, [{ ts: '1798249028273' }])
    assert.deepEqual(trades, [{ ts: '1798249028273' }])
  } finally {
    globalThis.fetch = original
  }
})

test('clock timing callback reports only the successful retry attempt', async () => {
  const originalFetch = globalThis.fetch
  const originalNow = Date.now
  let now = 1_800_000_000_000
  let attempts = 0
  let timing: [number, number] | null = null
  Date.now = () => now
  globalThis.fetch = async () => {
    if (++attempts === 1) {
      now += 8_000
      throw new DOMException('timed out', 'TimeoutError')
    }
    now += 20
    return new Response(JSON.stringify({ code: '0', data: [{ ts: String(now) }] }), { status: 200 })
  }
  try {
    await okxGet('public/time', 'time', true, (sent, received) => { timing = [sent, received] })
    assert.equal(attempts, 2)
    assert.deepEqual(timing, [1_800_000_008_000, 1_800_000_008_020])
  } finally {
    globalThis.fetch = originalFetch
    Date.now = originalNow
  }
})
