import { INST_ID, REST_BASE } from '../../../../lib/xau/constants'

const paths = {
  time: 'public/time',
  instruments: `public/instruments?instType=SWAP&instId=${INST_ID}`,
  'open-interest': `public/open-interest?instType=SWAP&instId=${INST_ID}`,
  trades: `market/trades?instId=${INST_ID}&limit=500`,
} as const

const perTwoSeconds = { time: 2, instruments: 2, 'open-interest': 2, trades: 6 } as const
const windowMs = 2000
const requests: Record<keyof typeof paths, number[]> = { time: [], instruments: [], 'open-interest': [], trades: [] }

export async function GET(_request: Request, { params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params
  if (!Object.hasOwn(paths, kind)) return new Response(null, { status: 404 })
  const key = kind as keyof typeof paths
  const now = Date.now()
  const recent = requests[key]
  while (recent.length && now - recent[0] >= windowMs) recent.shift()
  if (recent.length >= perTwoSeconds[key]) {
    return Response.json({ code: '50011', msg: 'OKX proxy quota busy', data: [] }, {
      status: 429,
      headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' },
    })
  }
  recent.push(now)

  try {
    const upstream = await fetch(`${REST_BASE}/${paths[key]}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(key === 'time' || key === 'instruments' ? 7000 : 3000),
    })
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('Content-Type') ?? 'application/json',
        'Cache-Control': 'no-store',
        ...(upstream.headers.has('Retry-After') ? { 'Retry-After': upstream.headers.get('Retry-After')! } : {}),
      },
    })
  } catch {
    return Response.json({ code: 'upstream_unavailable', msg: 'OKX request failed', data: [] }, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' },
    })
  }
}
