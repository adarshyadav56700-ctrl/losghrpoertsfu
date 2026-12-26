import { INST_ID, RATE_LIMITS, REST_BASE, type RateBucket } from './constants'

const WINDOW_MS = 2000
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Independent sliding-window token bucket per OKX endpoint. */
class SlidingWindow {
  private stamps: number[] = []
  constructor(private readonly max: number) {}
  async acquire() {
    for (;;) {
      const now = Date.now()
      while (this.stamps.length && now - this.stamps[0] >= WINDOW_MS) this.stamps.shift()
      if (this.stamps.length < this.max) { this.stamps.push(now); return }
      await sleep(WINDOW_MS - (now - this.stamps[0]) + 5)
    }
  }
}

const buckets = Object.fromEntries(Object.entries(RATE_LIMITS).map(([key, max]) => [key, new SlidingWindow(max)])) as Record<RateBucket, SlidingWindow>
let haltUntil = 0

export class OkxError extends Error {}

/** GET an OKX V5 public endpoint with per-bucket limiting and transient-failure back-off. */
export async function okxGet<T>(path: string, bucket: RateBucket, critical = true, onSuccessTiming?: (sent: number, received: number) => void): Promise<T[]> {
  const endpoint = path.split('?')[0]
  const url = path === 'public/time'
    ? '/api/okx/time'
    : path === `public/instruments?instType=SWAP&instId=${INST_ID}`
      ? '/api/okx/instruments'
      : path === `public/open-interest?instType=SWAP&instId=${INST_ID}`
        ? '/api/okx/open-interest'
        : path === `market/trades?instId=${INST_ID}&limit=500`
          ? '/api/okx/trades'
          : `${REST_BASE}/${path}`
  const attempts = critical ? 4 : 2
  for (let attempt = 0; attempt < attempts; attempt++) {
    const wait = haltUntil - Date.now()
    if (wait > 0) {
      if (!critical) throw new OkxError(`OKX rate-limit back-off active on ${endpoint}`)
      await sleep(wait)
    }
    await buckets[bucket].acquire()
    let response: Response
    const sent = Date.now()
    try {
      response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(critical ? 8000 : 4000) })
    } catch (err) {
      if (attempt === attempts - 1) {
        const reason = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'timeout' : 'network failure'
        throw new OkxError(`OKX request ${reason} on ${endpoint} after ${attempts} attempts`)
      }
      await sleep(250 * 2 ** attempt)
      continue
    }
    let body: { code?: string; msg?: string; data?: T[] } = {}
    try { body = await response.json() } catch { /* handled below */ }
    if (response.status === 429 || body.code === '50011') {
      const retryAfter = Number.parseInt(response.headers.get('Retry-After') ?? '5', 10)
      haltUntil = Date.now() + (Number.isFinite(retryAfter) ? retryAfter : 5) * 1000
      continue
    }
    if (response.status >= 500 && attempt < attempts - 1) {
      await sleep(250 * 2 ** attempt)
      continue
    }
    if (!response.ok) throw new OkxError(`OKX HTTP ${response.status} on ${endpoint}`)
    if (body.code !== '0' || !Array.isArray(body.data)) throw new OkxError(body.msg || `OKX error ${body.code} on ${endpoint}`)
    onSuccessTiming?.(sent, Date.now())
    return body.data
  }
  throw new OkxError(`OKX rate limit persisted on ${endpoint}`)
}

export const isRateHalted = () => Date.now() < haltUntil
