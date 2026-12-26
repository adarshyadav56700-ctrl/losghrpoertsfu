import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ScalpCardView } from '../../components/terminal/scalp-card'
import { CloseIntelPanel } from '../../components/terminal/candle-intel-panel'
import { TFS, TF_MS, WS_URLS, type Tf } from './constants'
import { emptyCloseIntel, lastClosedIndex } from './candle-intel'
import { emptyConfluence } from './confluence'
import { initIndicators } from './indicators'
import { XauEngine } from './engine'
import { emptyCard, updateAll8ScalpTradeCards } from './scalp-cards'
import type { FeedStatus, IndicatorState, ScalpCard, XBar } from './types'

const base = 1_800_000_000_000
const bar = (ts: number, closed: boolean, open = 100, close = 101): XBar => ({
  ts, open, close, high: Math.max(open, close) + 0.1, low: Math.min(open, close) - 0.1,
  volume: 100, quote_vol: 10000, close_ts: ts + 60_000, is_closed: closed,
  trades: 20, buy_vol: 80, sell_vol: 20, delta: 60,
})
function fixture() {
  const nowMs = base + 60 * TF_MS['4h'] + 1000
  const bars = Object.fromEntries(TFS.map(tf => [tf, Array.from({ length: 60 }, (_, i) =>
    bar(nowMs - (60 - i) * TF_MS[tf] - 1000, true)).concat(bar(nowMs - 1000, false))])) as Record<Tf, XBar[]>
  // Align every last close with this evaluation time, independently of timeframe.
  for (const tf of TFS) {
    bars[tf][59].ts = nowMs - TF_MS[tf] - 1000
    bars[tf][60].ts = nowMs - 1000
  }
  const ind = Object.fromEntries(TFS.map(tf => [tf, initIndicators(bars[tf])])) as Record<Tf, IndicatorState>
  const cards = Object.fromEntries(TFS.map(tf => [tf, emptyCard(tf)])) as Record<Tf, ScalpCard>
  const confluence = emptyConfluence()
  confluence.utc_vwap = 100
  return { bars, ind, cards, confluence, history: [], bbo: { bid: 100.9, ask: 101, bid_qty: 10, ask_qty: 10, spread: 0.1, ts: nowMs }, feedStatus: 'LIVE' as FeedStatus, nowMs, tickSz: 0.1 }
}

test('last confirmed index skips forming bars; indicators never commit an unconfirmed last bar', () => {
  const bars = Array.from({ length: 55 }, (_, i) => bar(base + i * 60_000, true))
  const ind = initIndicators(bars)
  bars.push(bar(base + 55 * 60_000, false, 100, 900))
  assert.equal(lastClosedIndex(bars), 54)
  assert.equal(initIndicators(bars).count, ind.count)
  assert.equal(initIndicators(bars).ema20, ind.ema20)
  assert.equal(lastClosedIndex([bar(base, false)]), -1)
})

test('locked levels remain immutable and valid on OKX tick grid when forming price reverses', () => {
  const f = fixture()
  updateAll8ScalpTradeCards(f)
  const sig = f.cards['1m'].locked_signal
  assert.ok(sig, f.cards['1m'].last_eval_note)
  assert.ok(sig.ideal_entry < sig.entry_price && sig.ideal_entry > sig.initial_sl)
  assert.ok(sig.tp1_price > sig.entry_price)
  for (const level of [sig.ideal_entry, sig.initial_sl, sig.tp1_price, sig.tp2_price, sig.tp3_price])
    assert.ok(Math.abs(level / 0.1 - Math.round(level / 0.1)) < 1e-6)
  const agreement = f.cards['1m'].closed_agreement_pct
  f.bars['1m'][60].close = 50
  f.confluence.utc_vwap = 500
  f.bbo.bid = 99.9
  f.bbo.ask = 100
  f.bbo.ts += 500
  f.nowMs += 500
  updateAll8ScalpTradeCards(f)
  assert.equal(f.cards['1m'].locked_signal, sig)
  assert.equal(f.cards['1m'].closed_agreement_pct, agreement)
  assert.equal(f.cards['1m'].locked_signal?.direction, 'LONG')
})

test('stale closes or stale BBO cannot create locks', () => {
  const staleClose = fixture()
  staleClose.nowMs += 30_000
  staleClose.bbo.ts = staleClose.nowMs
  updateAll8ScalpTradeCards(staleClose)
  assert.equal(staleClose.cards['1m'].locked_signal, null)
  const staleQuote = fixture()
  staleQuote.bbo.ts -= 20_000
  updateAll8ScalpTradeCards(staleQuote)
  assert.equal(staleQuote.cards['1m'].locked_signal, null)
})

test('ideal quote touch is not a fill; stale feed cannot resolve an active stop', () => {
  const f = fixture()
  updateAll8ScalpTradeCards(f)
  const sig = f.cards['1m'].locked_signal
  assert.ok(sig)
  f.bbo.ask = sig.ideal_entry
  f.bbo.bid = sig.ideal_entry - 0.1
  f.bbo.ts += 500
  f.nowMs += 500
  updateAll8ScalpTradeCards(f)
  assert.equal(f.cards['1m'].ideal_state, 'TOUCHED')
  assert.equal(f.cards['1m'].is_locked, true)
  f.feedStatus = 'STALE_HALT'
  f.bbo.bid = sig.initial_sl - 1
  f.nowMs += 500
  updateAll8ScalpTradeCards(f)
  assert.equal(f.cards['1m'].is_locked, true)
  f.feedStatus = 'LIVE'
  f.bbo.ts = f.nowMs
  updateAll8ScalpTradeCards(f)
  assert.equal(f.cards['1m'].is_locked, false)
  assert.equal(f.cards['1m'].last_resolved?.reason, 'INITIAL_SL_HIT')
})

test('rollover does not invent a confirmed close when OKX sends next bar first', () => {
  const e = new XauEngine() as any
  const first = [String(base), '100', '102', '99', '101', '20', '100', '10000', '0']
  const next = [String(base + 60_000), '101', '103', '100', '102', '20', '100', '10000', '0']
  e.handleCandle('1m', first)
  e.healing['1m'] = true
  e.handleCandle('1m', next)
  assert.equal(e.bars['1m'].length, 1)
  assert.equal(e.bars['1m'][0].is_closed, false)
  assert.equal(e.ind['1m'].count, 0)
  e.healing['1m'] = false
  e.handleCandle('1m', next, true)
  assert.equal(e.bars['1m'].length, 1)
  e.pendingCandles['1m'] = []
  e.handleCandle('1m', [...first.slice(0, 8), '1'])
  e.handleCandle('1m', next, true)
  assert.equal(e.ind['1m'].count, 1)
  assert.equal(e.bars['1m'].length, 2)
  e.stop()
})

test('short-side levels are tick-valid and ideal touch requires bid reaching the sell limit', () => {
  const f = fixture()
  for (const tf of TFS) {
    for (const b of f.bars[tf]) Object.assign(b, { open: 101, close: 100, high: 101.1, low: 99.9, delta: -60, buy_vol: 20, sell_vol: 80 })
    f.ind[tf] = initIndicators(f.bars[tf])
  }
  f.bbo.bid = 100
  f.bbo.ask = 100.1
  updateAll8ScalpTradeCards(f)
  const sig = f.cards['1m'].locked_signal
  assert.ok(sig, f.cards['1m'].last_eval_note)
  assert.equal(sig.direction, 'SHORT')
  assert.ok(sig.ideal_entry > sig.entry_price && sig.ideal_entry < sig.initial_sl)
  assert.ok(sig.tp1_price < sig.entry_price)
  f.bbo.bid = sig.ideal_entry - 0.1
  f.bbo.ask = sig.ideal_entry + 0.1
  f.nowMs += 500
  f.bbo.ts = f.nowMs
  updateAll8ScalpTradeCards(f)
  assert.equal(f.cards['1m'].ideal_state, 'PENDING')
  f.bbo.bid = sig.ideal_entry
  updateAll8ScalpTradeCards(f)
  assert.equal(f.cards['1m'].ideal_state, 'TOUCHED')
})

test('neutral cards show no setup instead of syncing for unavailable preview levels', () => {
  const card = emptyCard('5m')
  card.lock_state = 'SCANNING'
  card.closed_dir = 'NEUTRAL'
  card.closed_agreement_pct = 10.5
  const neutral = renderToStaticMarkup(createElement(ScalpCardView, { card, nowMs: base }))
  assert.equal((neutral.match(/NO SETUP/g) ?? []).length, 6)
  assert.match(neutral, /10\.5%/)
  const syncing = renderToStaticMarkup(createElement(ScalpCardView, { card: emptyCard('5m'), nowMs: base }))
  assert.equal((syncing.match(/NO SETUP/g) ?? []).length, 0)
  assert.equal((syncing.match(/SYNCING\.\.\./g) ?? []).length >= 6, true)
})

test('Close Intel labels the confirmed candle end time in UTC', () => {
  const cards = Object.fromEntries(TFS.map(tf => [tf, emptyCard(tf)])) as Record<Tf, ScalpCard>
  cards['1m'].close_intel = { ...emptyCloseIntel(), ready: true, bar_ts: Date.UTC(2026, 11, 25, 15, 32), close_time_ms: Date.UTC(2026, 11, 25, 15, 33) }
  const html = renderToStaticMarkup(createElement(CloseIntelPanel, { cards, active: '1m', onSelect: () => {} }))
  assert.match(html, /Closed UTC/)
  assert.match(html, /15:33/)
  assert.doesNotMatch(html, /15:32/)
})

test('OKX WebSocket connections prefer the recommended 443 endpoint', () => {
  assert.equal(WS_URLS.business[0], 'wss://ws.okx.com/ws/v5/business')
  assert.equal(WS_URLS.public[0], 'wss://ws.okx.com/ws/v5/public')
})

test('Step 1 continues when optional OKX OI and trade snapshots time out', async () => {
  const engine = new XauEngine() as any
  engine.business.start = () => {}
  engine.public.start = () => {}
  engine.get = async (path: string, _bucket: string, _critical: boolean, onSuccessTiming?: (sent: number, received: number) => void) => {
    if (path === 'public/time') {
      const sent = Date.now()
      onSuccessTiming?.(sent, Date.now())
      return [{ ts: String(Date.now()) }]
    }
    if (path.startsWith('public/instruments')) return [{ instId: 'XAU-USDT-SWAP', ctVal: '0.001', tickSz: '0.1' }]
    throw new Error(`OKX request timeout on ${path.split('?')[0]}`)
  }
  engine.fetchCandles = async () => []
  engine.fetchHistoryTrades = async () => ({ data: [], unavailable: true })
  engine.hydrateSolutionA = () => {}
  engine.restoreLocks = () => 0
  engine.recompute = () => {}
  engine.startTimers = () => {}
  await engine.runBoot()
  assert.equal(engine.hydrated, true)
  assert.equal(engine.error, null)
  assert.equal(engine.tickSz, 0.1)
  assert.equal(engine.boot[1].status, 'done')
  assert.match(engine.boot[1].detail, /OI awaiting WebSocket/)
  assert.match(engine.boot[1].detail, /tick trades awaiting WebSocket/)
  assert.match(engine.boot[2].detail, /historical trades unavailable/)
  engine.stop()
})

test('Step 1 clock uses the successful time response window, not slower parallel snapshots', async () => {
  const engine = new XauEngine() as any
  engine.business.start = () => {}
  engine.public.start = () => {}
  engine.get = async (path: string, _bucket: string, _critical: boolean, onSuccessTiming?: (sent: number, received: number) => void) => {
    if (path === 'public/time') {
      const sent = Date.now()
      onSuccessTiming?.(sent, Date.now())
      return [{ ts: String(Date.now()) }]
    }
    if (path.startsWith('public/instruments')) return [{ instId: 'XAU-USDT-SWAP', ctVal: '0.001', tickSz: '0.1' }]
    await new Promise(resolve => setTimeout(resolve, 1600))
    throw new Error('snapshot timeout')
  }
  engine.fetchCandles = async () => []
  engine.fetchHistoryTrades = async () => ({ data: [], unavailable: true })
  engine.hydrateSolutionA = () => {}
  engine.restoreLocks = () => 0
  engine.recompute = () => {}
  engine.startTimers = () => {}
  await engine.runBoot()
  assert.equal(engine.hydrated, true)
  assert.ok(Math.abs(engine.clockOffsetMs) < 500, `clock skew: ${engine.clockOffsetMs}ms`)
  engine.stop()
})
test('a slow clock sample does not reconnect a fresh feed but still catches late frames', async t => {
  t.mock.method(Date, 'now', () => base)
  const engine = new XauEngine() as any
  engine.business.start = () => {}
  engine.public.start = () => {}
  const reconnect = t.mock.method(engine.public, 'forceReconnect', () => {})
  engine.get = async (path: string, _bucket: string, _critical: boolean, onSuccessTiming?: (sent: number, received: number) => void) => {
    if (path === 'public/time') {
      onSuccessTiming?.(base - 4000, base)
      return [{ ts: String(base - 50) }]
    }
    if (path.startsWith('public/instruments')) return [{ instId: 'XAU-USDT-SWAP', ctVal: '0.001', tickSz: '0.1' }]
    return []
  }
  engine.fetchCandles = async () => []
  engine.hydrateSolutionA = () => {}
  engine.restoreLocks = () => 0
  engine.recompute = () => {}
  engine.startTimers = () => {}

  try {
    await engine.runBoot()
    assert.equal(engine.hydrated, true)
    for (let i = 0; i < 3; i++) engine.trackLatency(base - 60)
    assert.equal(reconnect.mock.callCount(), 0)
    assert.equal(engine.staleHalt, false)
    for (let i = 0; i < 3; i++) engine.trackLatency(base - 2000)
    assert.equal(reconnect.mock.callCount(), 1)
    assert.equal(engine.staleHalt, true)
  } finally {
    engine.stop()
  }
})

test('trade backfill preserves successful real pages when a later page times out', async () => {
  const engine = new XauEngine() as any
  const trade = (tradeId: number) => ({ instId: 'XAU-USDT-SWAP', tradeId: String(tradeId), ts: String(base), px: '100', sz: '1', side: 'buy' })
  const requests: string[] = []
  engine.get = async (path: string) => {
    requests.push(path)
    if (path.includes('after=200')) return [trade(199), trade(198)]
    throw new Error('OKX request timeout on market/history-trades')
  }
  const result = await engine.fetchHistoryTrades([trade(200)])
  assert.equal(result.unavailable, true)
  assert.deepEqual(result.data, [trade(199), trade(198)])
  assert.equal(requests.length, 2)
  engine.stop()
})
