import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GET } from '../../app/api/okx/[kind]/route'

const request = (kind: string, query = '') => GET(
  new Request(`http://localhost/api/okx/${kind}${query}`),
  { params: Promise.resolve({ kind }) }
)

test('mandatory startup routes forward real OKX time and contract responses', async () => {
  const originalFetch = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = async input => {
    urls.push(String(input))
    return new Response(JSON.stringify({ code: '0', data: [{ ts: '1798249028273' }] }), { status: 200 })
  }
  try {
    assert.deepEqual(await (await request('time', '?url=https://example.com')).json(), { code: '0', data: [{ ts: '1798249028273' }] })
    assert.equal((await request('instruments', '?instId=BTC-USDT-SWAP')).status, 200)
    assert.deepEqual(urls, [
      'https://www.okx.com/api/v5/public/time',
      'https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=XAU-USDT-SWAP',
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('mandatory OKX time response may take four seconds without server aborting first', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_input, init) => {
    await new Promise(resolve => setTimeout(resolve, 4100))
    if (init?.signal?.aborted) throw init.signal.reason
    return new Response(JSON.stringify({ code: '0', data: [{ ts: '1798249028273' }] }), { status: 200 })
  }
  try {
    const response = await request('time')
    assert.equal(response.status, 200)
    assert.equal((await response.json()).data[0].ts, '1798249028273')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('snapshot proxy only requests the fixed XAU contract and caps shared upstream calls', async () => {
  const originalFetch = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = async input => {
    urls.push(String(input))
    return new Response(JSON.stringify({ code: '0', data: [{ instId: 'XAU-USDT-SWAP', oiCcy: '1' }] }), { status: 200 })
  }
  try {
    assert.equal((await request('other')).status, 404)
    assert.equal((await request('toString')).status, 404)
    assert.equal((await request('open-interest', '?instId=BTC-USDT-SWAP')).status, 200)
    assert.equal((await request('open-interest')).status, 200)
    const limited = await request('open-interest')
    assert.equal(limited.status, 429)
    assert.equal(limited.headers.get('Retry-After'), '2')
    assert.deepEqual(urls, Array(2).fill('https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=XAU-USDT-SWAP'))
  } finally {
    globalThis.fetch = originalFetch
  }
})
