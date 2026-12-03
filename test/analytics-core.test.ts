import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import './hooks.ts'
import type { Storage } from '../src/analytics/core.ts'
import type { WireEvent } from '../src/analytics/wire.ts'

const { Analytics, SDK_VERSION, netTarget } = await import('../src/analytics/core.ts')
const { TYPES, unpack } = await import('../src/analytics/wire.ts')

const mem = (): Storage => {
  const m = new Map<string, string>()
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), remove: async (k) => void m.delete(k) }
}

// A client on a fake clock whose uploads are recorded; events() flushes and returns everything sent so far.
async function client(opts: { snapshots?: number; status?: (url: string, body: string) => number } = {}) {
  let t = 1_800_000_000_000
  const posts: { url: string; body: string; status: number }[] = []
  const fetcher = (async (u: unknown, init?: RequestInit) => {
    const url = String(u)
    const status = opts.status?.(url, String(init?.body)) ?? 200
    posts.push({ url, body: String(init?.body), status })
    return new Response('{}', { status })
  }) as typeof fetch
  const a = new Analytics({ appKey: 'spk_x', serverUrl: 'http://s', storage: mem(), now: () => t, flushMs: 60_000, fetch: fetcher, snapshots: opts.snapshots ?? 0 })
  await a.whenReady()
  const events = async (): Promise<WireEvent[]> => {
    await a.flush()
    return posts.filter((p) => p.url.endsWith('/events') && p.status === 200).flatMap((p) => unpack(JSON.parse(p.body)).events)
  }
  return { a, events, posts, tick: (ms: number) => void (t += ms) }
}
const tap = (x = 100, y = 100, extra: Record<string, unknown> = {}) => ({ el: 'Button', id: 'b', label: 'Go', x, y, nx: 250, ny: 125, ...extra })
const taps = (ev: WireEvent[]) => ev.filter((e) => e.type === 'tap').map((e) => e.props)

test('wire: TYPES is append-only; net, field, state and gesture are codes 14, 15, 16 and 17', () => {
  assert.deepEqual(TYPES.slice(0, 14), ['session', 'open', 'close', 'screen', 'leave', 'tap', 'rage', 'scroll', 'error', 'slow', 'purchase', 'custom', 'identify', 'snapshot'])
  assert.deepEqual([TYPES.indexOf('net'), TYPES.indexOf('field'), TYPES.indexOf('state'), TYPES.indexOf('gesture')], [14, 15, 16, 17])
  assert.equal(TYPES.length, 18)
})

test('SDK_VERSION matches package.json (bump both together)', () => {
  assert.equal(SDK_VERSION, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
})

test('resp: ms from a tap to the next screen change or request start, within 1.5 s, newest tap only', async () => {
  const { a, events, tick } = await client()
  a.screenView('home')
  tick(1000)
  a.tap(tap())
  tick(400)
  a.screenView('detail')
  tick(1000)
  a.tap(tap(10, 10))
  tick(250)
  a.netStart()
  tick(2000)
  a.tap(tap(50, 50))
  tick(1600)
  a.screenView('home')
  tick(1000)
  a.tap(tap(300, 300))
  tick(100)
  a.tap(tap(200, 600))
  tick(300)
  a.netStart()
  tick(1300)
  const ev = await events()
  const tp = ev.filter((e) => e.type === 'tap')
  assert.deepEqual(tp.map((e) => e.props?.resp), [400, 250, undefined, undefined, 300])
  assert.deepEqual(tp.map((e) => e.screen), ['home', 'detail', 'detail', 'home', 'home'])
  const first = ev.findIndex((e) => e.type === 'tap')
  assert.deepEqual(ev.slice(first, first + 3).map((e) => [e.type, e.name]), [['tap', undefined], ['leave', 'home'], ['screen', 'detail']], 'the tap is queued before the screen change it caused')
  assert.equal(tp[0].ts, 1_800_000_000_000 + 1000)
  a.stop()
})

test('a tap still waiting is queued on flush once 1.5 s passed, and on background at once', async () => {
  const { a, events, tick } = await client()
  a.screenView('home')
  a.tap(tap())
  tick(500)
  assert.equal(taps(await events()).length, 0, 'still waiting for a response')
  tick(1100)
  assert.equal(taps(await events()).length, 1)
  a.tap(tap())
  a.background()
  const ev = await events()
  assert.deepEqual(ev.slice(-3).map((e) => e.type), ['tap', 'leave', 'close'])
  a.stop()
})

test('dead taps: dead unless the screen changes within 1.5 s; a dead tap carries no resp', async () => {
  const { a, events, tick } = await client()
  a.screenView('home')
  a.tap(tap(10, 10, { dead: true }))
  tick(300)
  a.tap(tap(200, 200, { dead: true }))
  tick(1200)
  a.screenView('next')
  tick(100)
  a.tap(tap(10, 10, { dead: true }))
  tick(200)
  a.netStart()
  tick(1400)
  a.tap(tap(300, 300, { dead: true }))
  tick(1600)
  a.screenView('home')
  const tp = taps(await events())
  assert.deepEqual(tp.map((p) => [p?.dead, p?.resp]), [[1, undefined], [undefined, 1200], [1, undefined], [1, undefined]])
  a.stop()
})

test('rage: 3 taps within 800 ms and 40 pt, unless every tap in the burst had a response', async () => {
  const { a, events, tick } = await client()
  a.screenView('stepper')
  for (let i = 0; i < 3; i++) {
    a.tap(tap(100, 100, { id: 'plus' }))
    tick(50)
    a.netStart()
    tick(150)
  }
  tick(2000)
  for (let i = 0; i < 3; i++) {
    a.tap(tap(100, 300, { id: 'cta' }))
    tick(200)
  }
  tick(2000)
  for (let i = 0; i < 3; i++) {
    a.tap(tap(100, 500, { id: 'mix' }))
    tick(100)
    if (i < 2) a.netStart()
    tick(100)
  }
  tick(2000)
  const ev = await events()
  const rage = ev.filter((e) => e.type === 'rage')
  assert.deepEqual(rage.map((e) => e.props?.id), ['cta', 'mix'])
  const lastCta = ev.filter((e) => e.type === 'tap' && e.props?.id === 'cta').pop()!
  assert.equal(rage[0].ts, lastCta.ts)
  assert.equal(ev.indexOf(rage[0]), ev.indexOf(lastCta) + 1)
  assert.deepEqual(Object.keys(rage[0].props ?? {}), ['el', 'id', 'label', 'n', 'x', 'y'])
  a.stop()
})

test('tap props keep their wire order with resp last', async () => {
  const { a, events, tick } = await client()
  a.screenView('home')
  a.tap(tap(1, 2, { dead: true, input: true }))
  tick(100)
  a.screenView('x')
  a.tap(tap(1, 2, { dead: true }))
  a.background()
  const tp = taps(await events())
  assert.deepEqual(Object.keys(tp[0] ?? {}), ['el', 'x', 'y', 'nx', 'ny', 'id', 'label', 'input', 'resp'])
  assert.deepEqual(Object.keys(tp[1] ?? {}), ['el', 'x', 'y', 'nx', 'ny', 'id', 'label', 'dead'])
  a.stop()
})

test('net: only failures and slow calls become events, with a templated path and no query', async () => {
  const { a, events } = await client()
  a.screenView('paywall')
  a.net('get', 'https://api.example.com/v1/offerings?user=anna@x.io', 200, 120)
  a.net('post', 'https://user:pw@API.example.com/v1/users/123/orders/3f2c1d4e-9a8b-4c7d-8e6f-123456789abc/items?x=1#f', 500, 80)
  a.net('GET', 'https://api.example.com/v1/feed', 0, 15_000)
  a.net('GET', 'https://cdn.example.com/img/5f8d0d55b54764421b7156c3.png', 200, 3500)
  a.net('PUT', '/relative/path/42', 404, 30)
  const net = (await events()).filter((e) => e.type === 'net')
  assert.deepEqual(net.map((e) => e.props), [
    { m: 'POST', host: 'api.example.com', path: '/v1/users/:id/orders/:id/items', s: 500, ms: 80 },
    { m: 'GET', host: 'api.example.com', path: '/v1/feed', s: 0, ms: 15000 },
    { m: 'GET', host: 'cdn.example.com', path: '/img/:id.png', s: 200, ms: 3500 },
    { m: 'PUT', host: '', path: '/relative/path/:id', s: 404, ms: 30 }
  ])
  assert.ok(net.every((e) => e.screen === 'paywall'))
  assert.ok(!JSON.stringify(net).includes('anna') && !JSON.stringify(net).includes('pw'))
  a.stop()
})

test('netTarget templates ids, UUIDs, hex, digit runs, tokens and emails; keeps words and versions', () => {
  const p = (u: string) => netTarget(u).path
  assert.equal(p('https://h/v2/oauth2-callback'), '/v2/oauth2-callback')
  assert.equal(p('https://h/users/42/avatar'), '/users/:id/avatar')
  assert.equal(p('https://h/days/2026-11-29'), '/days/:id')
  assert.equal(p('https://h/u/01HZX3K4Q9V7RS2M8T5N6P0YBC'), '/u/:id')
  assert.equal(p('https://h/by-email/anna%40mail.com'), '/by-email/:id')
  assert.equal(p('https://h/a/deadbeefdeadbeef00'), '/a/:id')
  assert.equal(netTarget('https://h:8443').path, '/')
  assert.equal(netTarget('https://h:8443/x').host, 'h:8443')
})

test('bug 12: snapshot upload retries on 5xx and 429, drops on other 4xx, never re-sends a delivered one', async () => {
  const codes: Record<string, number[]> = { home: [503, 429], about: [400] }
  const c = await client({ snapshots: 1, status: (url, body) => (url.endsWith('/snapshots') ? (codes[JSON.parse(body).screen]?.shift() ?? 200) : 200) })
  for (const s of ['home', 'about', 'help']) {
    c.a.screenView(s)
    c.a.snapshot({ screen: s, w: 400, h: 800, nodes: [['v', 0, 0, 400, 800]] })
  }
  for (let i = 0; i < 4; i++) await c.a.flush()
  const sent = c.posts.filter((p) => p.url.endsWith('/snapshots')).map((p) => JSON.parse(p.body).screen + ':' + p.status)
  assert.deepEqual(sent, ['home:503', 'home:429', 'home:200', 'about:400', 'help:200'])
  c.a.stop()
})

test('step 11: one redaction for messages, props and paths (conformance 20)', async () => {
  const { redact } = await import('../src/analytics/privacy.ts')
  assert.equal(redact('Mail anna@x.io, call +1 (555) 123-4567, order 123456, id 0193d1c2-5b7e-7c1a-9f3e-2a4b6c8d0e1f, eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig, https://a.io/p?t=1'), 'Mail [email], call [phone], order [n], id [id], [token], https://a.io/p')
  assert.equal(redact('hash deadbeefcafebabe1234, key sk_live_51HxYzAbCdEfGh12345678, Authorization: Bearer abc.def-123, /me?token=abc'), 'hash [id], key [token], Authorization: Bearer [token], /me')
  assert.equal(redact('555 123 4567 / 2026-11-29 / 1764281000000'), '[phone] / [n] / [n]')
  for (const keep of ['Network request failed', "Cannot read property 'x' of undefined", 'v1.4.2 (87)', 'Total $9.99 for 12 days', 'at 12:30']) assert.equal(redact(keep), keep)
})

test('step 11: custom props and identify traits drop personal-data keys (one dev warning each) and redact strings', async () => {
  const { a, events } = await client()
  const warn = console.warn
  const warned: string[] = []
  console.warn = (m: string) => void warned.push(m)
  const g = globalThis as { __DEV__?: boolean }
  g.__DEV__ = true
  try {
    a.track('signup anna@x.io', { email: 'anna@x.io', user_name: 'Anna', plan: 'pro', note: 'call +1 555 123 4567', n: 3, deep: { Phone: '1', ok: 'order 98765' }, list: ['a@b.co', 2, { token: 't', k: 1 }] })
    a.track('again', { email: 'b@x.io' })
    a.identify('u1', { email: 'anna@x.io', plan: 'pro', homeAddress: 'x' })
  } finally {
    console.warn = warn
    delete g.__DEV__
  }
  const ev = await events()
  const c = ev.find((e) => e.type === 'custom')!
  assert.equal(c.name, 'signup [email]')
  assert.deepEqual(c.props, { plan: 'pro', note: 'call [phone]', n: 3, deep: { ok: 'order [n]' }, list: ['[email]', 2, { k: 1 }] })
  assert.deepEqual(ev.find((e) => e.type === 'identify')!.props, { traits: { plan: 'pro' } })
  assert.deepEqual(warned.map((w) => /"(\w+)"/.exec(w)?.[1]), ['email', 'user_name', 'Phone', 'token', 'homeAddress'], 'one warning per key, never twice')
  assert.ok(!JSON.stringify(ev).includes('anna'))
  a.stop()
})

test('step 11: error messages are redacted; net paths turn encoded, non-ASCII and redactable segments into :id', async () => {
  const { a, events } = await client()
  a.error(new Error('No user anna@x.io (id 0193d1c2-5b7e-7c1a-9f3e-2a4b6c8d0e1f) at https://api.x.io/u?t=secret'))
  const msg = (await events()).find((e) => e.type === 'error')!.props!.msg
  assert.equal(msg, 'No user [email] (id [id]) at https://api.x.io/u')
  const p = (u: string) => netTarget(u).path
  assert.equal(p('https://h/users/John%20Smith/posts'), '/users/:id/posts')
  assert.equal(p('https://h/users/Анна'), '/users/:id')
  assert.equal(p('https://h/t/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0'), '/t/:id')
  assert.equal(p('https://h/users/anna/posts'), '/users/anna/posts', 'a plain-word name is not detectable (PROTOCOL §7)')
  a.stop()
})

test('step 11: masked taps (ShotikMask, secure input) keep no position, in the tap and in its rage', async () => {
  const { a, events, tick } = await client()
  a.screenView('pin')
  for (let i = 0; i < 3; i++) (a.tap(tap(100, 100, { masked: true, id: 'pin', label: undefined, dead: true })), tick(100))
  a.tap(tap(10, 20))
  tick(2000)
  const ev = await events()
  const tp = taps(ev)
  assert.deepEqual(Object.keys(tp[0]!), ['el', 'id', 'dead'])
  assert.deepEqual(Object.keys(tp[3]!), ['el', 'x', 'y', 'nx', 'ny', 'id', 'label'])
  assert.deepEqual(Object.keys(ev.find((e) => e.type === 'rage')!.props!), ['el', 'id', 'n'])
  a.stop()
})

test('step 12: state: the first walk on a screen is its baseline, a changed one is sent, a quiet one only moves it', async () => {
  const { a, events, tick } = await client()
  a.screenView('onboarding')
  a.uiState('0000000a', 3)
  tick(1000)
  a.uiState('0000000a', 3)
  tick(1000)
  a.uiState('0000000b', 4)
  tick(1000)
  a.uiState('0000000c', 9, true)
  tick(1000)
  a.uiState('0000000c', 9)
  a.screenView('paywall')
  a.uiState('0000000b', 4)
  tick(1000)
  a.uiState(null)
  a.uiState('0000000d', 2)
  const st = (await events()).filter((e) => e.type === 'state').map((e) => [e.screen, e.props])
  assert.deepEqual(st, [['onboarding', { h: '0000000b', n: 4 }], ['paywall', { h: '0000000d', n: 2 }]])
  a.stop()
})

test('step 12: a state change answers every tap waiting for the walk, so a fast stepper is not rage (conformance 22)', async () => {
  const { a, events, tick } = await client()
  a.screenView('onboarding')
  a.uiState('00000001', 2)
  for (let i = 0; i < 3; i++) (a.tap(tap(200, 700, { id: 'next' })), tick(200))
  tick(200)
  a.uiState('00000002', 2)
  tick(2000)
  let ev = await events()
  assert.deepEqual(taps(ev).map((p) => p?.resp), [800, 600, 400])
  assert.equal(ev.filter((e) => e.type === 'rage').length, 0)
  assert.deepEqual(ev.filter((e) => e.type === 'state').map((e) => e.props), [{ h: '00000002', n: 2 }])
  for (let i = 0; i < 3; i++) (a.tap(tap(200, 700, { id: 'next' })), tick(200))
  tick(200)
  a.uiState('00000002', 2)
  tick(2000)
  ev = (await events()).slice(ev.length)
  assert.deepEqual(taps(ev).map((p) => p?.resp), [undefined, undefined, undefined], 'an unchanged walk answers nothing')
  assert.equal(ev.filter((e) => e.type === 'rage').length, 1)
  a.stop()
})

test('step 12: waiting taps: a screen change answers only the newest; dead taps never wait; a stale wait is released by time', async () => {
  const { a, events, tick } = await client()
  a.screenView('a')
  a.uiState('00000001', 1)
  a.tap(tap(10, 10, { id: 'one' }))
  tick(100)
  a.tap(tap(300, 300, { id: 'two' }))
  tick(100)
  a.screenView('b')
  a.tap(tap(10, 10, { id: 'dead', dead: true }))
  tick(100)
  a.tap(tap(300, 300, { id: 'late' }))
  tick(100)
  a.tap(tap(10, 10, { id: 'last' }))
  tick(1700)
  const tp = taps(await events())
  assert.deepEqual(tp.map((p) => [p?.id, p?.resp, p?.dead]), [['one', undefined, undefined], ['two', 100, undefined], ['dead', undefined, 1], ['late', undefined, undefined], ['last', undefined, undefined]])
  a.stop()
})

test('step 13: field: one event per focus span, focus time as ts, edits capped, secure inputs without edits (conformance 23)', async () => {
  const { a, events, tick } = await client()
  a.screenView('signup')
  const t0 = 1_800_000_000_000
  a.field({ id: 'email', el: 'TextInput#email', ts: t0, ms: 2500.4, edits: 3, filled: true, screen: 'signup' })
  a.field({ id: 'h1x', el: 'TextInput', ts: t0 + 3000, ms: 900, edits: 57, filled: false, screen: 'signup' })
  a.field({ id: 'pw', el: 'TextInput#pw', ts: t0 + 4000, ms: 1200, filled: true, screen: 'signup' })
  tick(10)
  const f = (await events()).filter((e) => e.type === 'field')
  assert.deepEqual(f.map((e) => [e.ts - t0, e.screen, e.props]), [
    [0, 'signup', { id: 'email', el: 'TextInput#email', ms: 2500, edits: 3, filled: 1 }],
    [3000, 'signup', { id: 'h1x', el: 'TextInput', ms: 900, edits: 20 }],
    [4000, 'signup', { id: 'pw', el: 'TextInput#pw', ms: 1200, filled: 1 }]
  ])
  assert.deepEqual(Object.keys(f[0].props!), ['id', 'el', 'ms', 'edits', 'filled'])
  a.stop()
})

test('step 12: store truth: renewals and trial conversions from the entitlement watermark, once each (conformance 24)', async () => {
  const st = mem()
  let t = 1_800_000_000_000
  const posts: string[] = []
  const fetcher = (async (u: unknown, init?: RequestInit) => (String(u).endsWith('/events') && posts.push(String(init?.body)), new Response('{}'))) as typeof fetch
  const mk = async () => {
    const a = new Analytics({ appKey: 'k', serverUrl: 'http://s', storage: st, now: () => t, flushMs: 60_000, fetch: fetcher, snapshots: 0 })
    await a.whenReady()
    return a
  }
  const buys = async (a: InstanceType<typeof Analytics>) => (await a.flush(), posts.flatMap((b) => unpack(JSON.parse(b)).events).filter((e) => e.type === 'purchase').map((e) => e.props))
  let a = await mk()
  const day = 86_400_000
  a.entitled([{ product: 'old.life', at: t - 30 * day, first: t - 30 * day }])
  a.entitled([{ product: 'pro.monthly', at: t + 1000, first: t + 1000, trial: true }])
  a.entitled([{ product: 'pro.monthly', at: t + 1000, first: t + 1000, trial: true }])
  assert.deepEqual(await buys(a), [{ product: 'pro.monthly', status: 'done', store: 'revenuecat', trial: 1, at: t + 1000 }])
  t += 1000
  await new Promise((r) => setTimeout(r, 5))
  a.stop()
  a = await mk()
  a.entitled([{ product: 'pro.monthly', at: t + 7 * day, first: t, trial: false }, { product: 'old.life', at: t - 30 * day }])
  a.entitled([{ product: 'pro.monthly', at: t + 37 * day, first: t }])
  a.entitled([{ product: 'pro.yearly', at: t + 40 * day, first: t }], true)
  a.entitled([{ product: 'pro.yearly', at: t + 40 * day, first: t }])
  const all = await buys(a)
  assert.deepEqual(all.slice(1), [
    { product: 'pro.monthly', status: 'done', store: 'revenuecat', renew: 1, conv: 1, at: t + 7 * day },
    { product: 'pro.monthly', status: 'done', store: 'revenuecat', renew: 1, at: t + 37 * day }
  ], 'the watermark survives a restart; a quiet restore and its later echo send nothing')
  assert.deepEqual(Object.keys(all[1]!), ['product', 'status', 'store', 'renew', 'conv', 'at'])
  a.stop()
})

test('gesture and scroll events: props in protocol order, no positions; close carries perf', async () => {
  const { a, events, tick } = await client()
  a.screenView('home')
  a.gesture({ k: 'pinch', dir: 'out', dx: 1.4, dy: -2.6, ms: 320.4, el: 'Map', id: 'map', sc: 1.5049, ts: 1_800_000_000_100 })
  a.scrolled({ el: 'ScrollView#plans', id: 'plans', off: 800.2, len: 1200, vis: 400, hz: true, pg: 2, ts: 1_800_000_000_200, screen: 'home' })
  a.measure('tap', 0.02)
  a.measure('tap', 0.05)
  a.measure('walk', 0.9)
  tick(1000)
  a.background()
  const ev = await events()
  const g = ev.find((e) => e.type === 'gesture')!
  assert.deepEqual(Object.entries(g.props!), [['k', 'pinch'], ['dir', 'out'], ['dx', 1], ['dy', -3], ['ms', 320], ['el', 'Map'], ['id', 'map'], ['sc', 1.5]])
  assert.equal(g.ts, 1_800_000_000_100)
  const s = ev.find((e) => e.type === 'scroll')!
  assert.deepEqual(s.props, { el: 'ScrollView#plans', id: 'plans', off: 800, len: 1200, vis: 400, hz: 1, pg: 2 })
  assert.deepEqual(ev.find((e) => e.type === 'close')!.props, { perf: { tap: 0.05, walk: 0.9, rb: 0, eb: 0 } })
  a.stop()
})

test('event bytes budget: <= 25 KB of packed batches for a synthetic 3-minute session with taps, gestures, scrolls and fields', async () => {
  const { a, posts, tick } = await client()
  const tp = (i: number) => ({ el: 'Card>Button#cta-' + (i % 6), id: 'cta-' + (i % 6), label: 'Continue', x: 100 + i, y: 300, nx: 250, ny: 375 })
  for (let s = 0; s < 12; s++) {
    a.screenView(['home', 'feed', 'detail/[id]', 'onboarding', 'paywall', 'settings'][s % 6])
    tick(800)
    a.screenReady(300)
    for (let i = 0; i < 4; i++) {
      tick(1500)
      a.tap(tp(s * 4 + i))
      tick(200)
      a.netStart()
    }
    a.gesture({ k: 'swipe', dir: 'left', dx: -120, dy: 4, ms: 180, el: 'Pager', id: 'pager' })
    a.scrolled({ el: 'Feed>FlatList', id: 'h3k2j1', off: 640 + s, len: 4200, vis: 620, ts: 0 })
    a.scrolled({ el: 'Feed>FlatList', id: 'h3k2j1', off: 1280 + s, len: 4200, vis: 620, ts: 0 })
    if (s % 2) a.field({ id: 'email', el: 'TextInput#email', ts: 0, ms: 2400, edits: 12, filled: true })
    a.uiState('0000000' + (s % 10), 6)
    a.uiState('1000000' + (s % 10), 7)
    tick(15_000 - 800 - 4 * 1700)
  }
  a.background()
  await a.flush()
  const bytes = posts.filter((p) => p.url.endsWith('/events')).reduce((n, p) => n + p.body.length, 0)
  console.log('events: ' + (bytes / 1024).toFixed(1) + ' KB for a 3-minute session')
  assert.ok(bytes <= 25 * 1024, bytes + ' bytes')
  a.stop()
})
