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
