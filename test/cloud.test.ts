import { test } from 'node:test'
import assert from 'node:assert/strict'
import './hooks.ts'
import type { Storage } from '../src/analytics/core.ts'
import type { WireEvent } from '../src/analytics/wire.ts'

// RAH-267 (SDK 0.3.0): the default endpoint, the release plain-http policy, Retry-After, 413 batch halving and the
// on-device health filter for labels.

const { Analytics } = await import('../src/analytics/core.ts')
const { unpack } = await import('../src/analytics/wire.ts')
const { DEFAULT_SERVER, localHost, retryAfterMs, serverBase } = await import('../src/client.ts')
const { healthLabel, healthPattern } = await import('../src/analytics/privacy.ts')
const { HttpError, SupportClient } = await import('../src/client.ts')
const { describeTarget } = await import('../src/analytics/rn.tsx')

const mem = (): Storage => {
  const m = new Map<string, string>()
  return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), remove: async (k) => void m.delete(k) }
}

type Answer = number | { status: number; headers?: Record<string, string> }

// Analytics on a fake clock whose uploads are recorded; answer() picks each response.
async function client(opts: { serverUrl?: string; answer?: (url: string, body: string) => Answer; healthTerms?: string[]; snapshots?: number } = {}) {
  let t = 1_800_000_000_000
  const posts: { url: string; body: string; status: number }[] = []
  const fetcher = (async (u: unknown, init?: RequestInit) => {
    const url = String(u)
    const a = opts.answer?.(url, String(init?.body)) ?? 200
    const { status, headers } = typeof a === 'number' ? { status: a, headers: {} } : a
    posts.push({ url, body: String(init?.body), status })
    return new Response('{}', { status, headers })
  }) as typeof fetch
  const a = new Analytics({ appKey: 'spk_x', serverUrl: opts.serverUrl, storage: mem(), now: () => t, flushMs: 60_000, fetch: fetcher, snapshots: opts.snapshots ?? 0, healthTerms: opts.healthTerms })
  await a.whenReady()
  const sent = (): WireEvent[] => posts.filter((p) => p.url.endsWith('/events') && p.status === 200).flatMap((p) => unpack(JSON.parse(p.body)).events)
  return { a, posts, sent, tick: (ms: number) => void (t += ms), now: () => t }
}

// Runs fn with console.warn recorded and __DEV__ set as given (undefined = plain Node, as the other tests run).
async function withEnv<T>(dev: boolean | undefined, fn: (warns: string[]) => Promise<T>): Promise<T> {
  const g = globalThis as { __DEV__?: boolean }
  const warn = console.warn
  const warns: string[] = []
  console.warn = (...a: unknown[]) => void warns.push(a.join(' '))
  if (dev === undefined) delete g.__DEV__
  else g.__DEV__ = dev
  try {
    return await fn(warns)
  } finally {
    console.warn = warn
    delete g.__DEV__
  }
}

test('RAH-267 default endpoint: without serverUrl analytics and support use DEFAULT_SERVER in release builds', async () => {
  assert.equal(DEFAULT_SERVER, 'https://ingest.shotik.app')
  const g = globalThis as { fetch: typeof fetch }
  const f = g.fetch
  const calls: string[] = []
  g.fetch = (async (u: unknown) => (calls.push(String(u)), new Response('{"error":"x"}', { status: 400 }))) as typeof fetch
  try {
    await withEnv(false, async (warns) => {
      const c = await client()
      c.a.track('opened')
      await c.a.flush()
      assert.equal(c.a.server, DEFAULT_SERVER)
      assert.equal(c.posts[0]?.url, DEFAULT_SERVER + '/analytics/v1/events')
      c.a.stop()
      const s = new SupportClient({ appKey: 'spk_x' })
      await s.identify().catch(() => {})
      assert.equal(calls[0], DEFAULT_SERVER + '/support/v1/identify')
      s.stop()
      assert.equal(warns.length, 0)
    })
  } finally {
    g.fetch = f
  }
})

test('RAH-267 http policy: release builds reach https anywhere and plain http only on loopback, *.local and private ranges', async () => {
  for (const h of ['localhost', '127.0.0.1', '::1', '[::1]', 'macbook.local', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.20', '169.254.3.4', 'fd12:3456::1', 'fc00::1']) assert.equal(localHost(h), true, h)
  for (const h of ['s', 'example.com', 'ingest.shotik.app', '172.32.0.1', '172.15.0.1', '192.169.0.1', '8.8.8.8', '11.0.0.1', '256.168.1.1', 'fe80::1', 'fd1::1', 'local.example.com']) assert.equal(localHost(h), false, h)
  await withEnv(false, async (warns) => {
    for (const ok of ['https://example.com', 'http://macbook.local:4590', 'http://192.168.1.20:4590/', 'http://127.0.0.1:4590', 'http://[fd00::2]:4590']) assert.equal(serverBase(ok, false), ok.replace(/\/$/, ''), ok)
    assert.equal(warns.length, 0)
    assert.equal(serverBase('http://example.com', false), null)
    assert.equal(serverBase('http://user@8.8.8.8:80', false), null)
    assert.equal(warns.length, 2)
    assert.equal(serverBase('http://example.com', true), 'http://example.com', 'dev builds allow anything')
  })
})

test('RAH-267 http policy: a release build sends nothing to a public http host; *.local and 192.168.x go through', async () => {
  await withEnv(false, async (warns) => {
    const pub = await client({ serverUrl: 'http://api.example.com' })
    pub.a.track('x')
    await pub.a.flush()
    assert.equal(pub.posts.length, 0)
    assert.equal(warns.length, 1)
    assert.match(warns[0], /plain http/)
    pub.a.stop()
    for (const url of ['http://macbook.local:4590', 'http://192.168.1.20:4590', 'https://api.example.com']) {
      const c = await client({ serverUrl: url })
      c.a.track('x')
      await c.a.flush()
      assert.equal(c.posts[0]?.url, url + '/analytics/v1/events', url)
      c.a.stop()
    }
    assert.equal(warns.length, 1)
  })
  await withEnv(true, async (warns) => {
    const dev = await client({ serverUrl: 'http://api.example.com' })
    dev.a.track('x')
    await dev.a.flush()
    assert.equal(dev.posts.length, 1, '__DEV__ allows plain http anywhere')
    dev.a.stop()
    assert.equal(warns.length, 0)
  })
  await withEnv(false, async () => {
    const g = globalThis as { fetch: typeof fetch }
    const f = g.fetch
    let calls = 0
    g.fetch = (async () => (calls++, new Response('{}'))) as typeof fetch
    try {
      const s = new SupportClient({ appKey: 'spk_x', serverUrl: 'http://api.example.com' })
      await s.identify().catch(() => {})
      assert.equal(calls, 0, 'support sends nothing either')
      s.stop()
    } finally {
      g.fetch = f
    }
  })
})

test('RAH-267 Retry-After: seconds or an HTTP date, capped at 1 h', () => {
  const now = Date.parse('2026-11-29T12:00:00Z')
  assert.equal(retryAfterMs('120', now), 120_000)
  assert.equal(retryAfterMs('Sun, 29 Nov 2026 12:00:30 GMT', now), 30_000)
  assert.equal(retryAfterMs('86400', now), 3_600_000)
  for (const bad of [null, undefined, '', 'soon', '0', 'Sun, 29 Nov 2026 11:00:00 GMT']) assert.equal(retryAfterMs(bad, now), undefined)
})

test('RAH-267 Retry-After: analytics waits at least that long after a 429 or 503 before uploading again', async () => {
  for (const status of [429, 503]) {
    let first = true
    const c = await client({ serverUrl: 'https://i.example', answer: (url) => (url.endsWith('/events') && first ? ((first = false), { status, headers: { 'retry-after': '120' } }) : 200) })
    c.a.track('x')
    await c.a.flush()
    assert.equal(c.posts.length, 1)
    c.tick(60_000)
    await c.a.flush()
    assert.equal(c.posts.length, 1, 'nothing before Retry-After')
    c.tick(60_001)
    await c.a.flush()
    assert.equal(c.posts.length, 2)
    assert.deepEqual(c.sent().map((e) => e.name).filter(Boolean), ['x'])
    c.a.stop()
  }
  const capped = await client({ serverUrl: 'https://i.example', answer: (url) => (url.endsWith('/replay') || url.endsWith('/snapshots') ? 200 : { status: 429, headers: { 'retry-after': '999999' } }) })
  capped.a.track('x')
  await capped.a.flush()
  capped.tick(3_600_001)
  await capped.a.flush()
  assert.equal(capped.posts.length, 2, 'capped at 1 h')
  capped.a.stop()
  const plain = await client({ serverUrl: 'https://i.example', answer: (url) => (url.endsWith('/events') ? 429 : 200) })
  plain.a.track('x')
  await plain.a.flush()
  await plain.a.flush()
  assert.equal(plain.posts.length, 2, 'without the header only the backoff applies (a direct flush still runs)')
  plain.a.stop()
})

test('RAH-267 Retry-After: snapshots and replay also hold the uploads', async () => {
  let n = 0
  const c = await client({ serverUrl: 'https://i.example', snapshots: 1, answer: (url) => (url.endsWith('/snapshots') && n++ === 0 ? { status: 503, headers: { 'retry-after': '30' } } : 200) })
  c.a.screenView('home')
  c.a.snapshot({ screen: 'home', w: 400, h: 800, nodes: [['v', 0, 0, 400, 800]] })
  await c.a.flush()
  const count = c.posts.length
  c.a.track('later')
  await c.a.flush()
  assert.equal(c.posts.length, count, 'no upload inside the window')
  c.tick(30_001)
  await c.a.flush()
  assert.deepEqual(c.posts.filter((p) => p.url.endsWith('/snapshots')).map((p) => p.status), [503, 200])
  c.a.stop()
})

test('RAH-267 Retry-After: support sends and identify wait for it', async () => {
  const g = globalThis as { fetch: typeof fetch }
  const f = g.fetch
  const calls: string[] = []
  g.fetch = (async (u: unknown) => (calls.push(String(u)), new Response('{"error":"slow down"}', { status: 429, headers: { 'retry-after': '30' } }))) as typeof fetch
  try {
    const s = new SupportClient({ appKey: 'spk_x', serverUrl: 'https://i.example' })
    await s.identify().catch(() => {})
    assert.equal(calls.length, 1)
    const e = await s.request('POST', '/support/v1/identify', {}).catch((x) => x)
    assert.ok(e instanceof HttpError)
    assert.equal(e.status, 429)
    assert.ok(e.retryAfter > 29_000 && e.retryAfter <= 30_000, String(e.retryAfter))
    await s.identify().catch(() => {})
    assert.equal(calls.length, 1, 'no request inside the Retry-After window')
    s.stop()
  } finally {
    g.fetch = f
  }
})

test('RAH-267 413: the events batch halves until it fits, recovers to 300, and a lone event that still gets 413 is dropped', async () => {
  const sizes: number[] = []
  let limit = 100
  const c = await client({ serverUrl: 'https://i.example', answer: (url, body) => {
    if (!url.endsWith('/events')) return 200
    const n = unpack(JSON.parse(body)).events.length
    sizes.push(n)
    return n > limit ? 413 : 200
  } })
  for (let i = 0; i < 260; i++) c.a.track('e' + i)
  for (let i = 0; i < 4 && c.a.pending; i++) await c.a.flush()
  const names = c.sent().map((e) => e.name).filter((n) => n?.startsWith('e'))
  assert.equal(names.length, 260, 'nothing dropped')
  assert.equal(new Set(names).size, 260, 'nothing sent twice')
  assert.deepEqual(sizes, [261, 130, 65, 196, 98, 98], 'halved per 413; the next flush starts at 300 again')
  assert.equal(c.a.pending, 0)
  limit = Infinity
  sizes.length = 0
  for (let i = 0; i < 320; i++) c.a.track('f' + i)
  await c.a.flush()
  assert.equal(sizes[0], 300, 'back to 300 after a success')
  await c.a.flush()
  assert.equal(c.a.pending, 0)
  limit = 0
  sizes.length = 0
  c.a.track('huge')
  c.a.track('huge2')
  await c.a.flush()
  await c.a.flush()
  assert.deepEqual(sizes, [2, 1, 1])
  assert.equal(c.a.pending, 0, 'single events that still get 413 are dropped')
  c.a.stop()
})

test('RAH-267 replay 403 (replay_off / replay_quota): queued chunks are dropped, replay stays off, events still go', async () => {
  for (const error of ['replay_off', 'replay_quota']) {
    const st = mem()
    const chunk = (seq: number) => ({ sess: 's_1', seq, t: 1_800_000_000_000 + seq, keyframe: { screen: 'home', w: 400, h: 800, nodes: [] } })
    await st.set('shotik.analytics.replay', JSON.stringify({ why: 'crash', chunks: [chunk(1), chunk(2)] }))
    const posts: { url: string; status: number }[] = []
    const fetcher = (async (u: unknown) => {
      const url = String(u)
      const status = url.endsWith('/replay') ? 403 : 200
      posts.push({ url, status })
      return new Response(JSON.stringify(status === 403 ? { error } : {}), { status })
    }) as typeof fetch
    const a = new Analytics({ appKey: 'spk_x', serverUrl: 'https://i.example', storage: st, flushMs: 60_000, fetch: fetcher, snapshots: 0 })
    await a.whenReady()
    await a.flush()
    assert.equal(posts.filter((p) => p.url.endsWith('/replay')).length, 1, error)
    assert.equal(a.replayBuffer.out.length, 0, 'queued chunks dropped')
    assert.equal(a.replayOn, false, 'no more replay this process')
    a.track('after')
    await a.flush()
    assert.equal(posts.filter((p) => p.url.endsWith('/replay')).length, 1, 'never retried')
    assert.equal(posts.filter((p) => p.url.endsWith('/events')).length, 2, 'events unaffected')
    a.stop()
  }
})

test('RAH-267 413: a snapshot that gets 413 is dropped like other 4xx', async () => {
  const c = await client({ serverUrl: 'https://i.example', snapshots: 1, answer: (url) => (url.endsWith('/snapshots') ? 413 : 200) })
  c.a.screenView('home')
  c.a.snapshot({ screen: 'home', w: 400, h: 800, nodes: [['v', 0, 0, 400, 800]] })
  await c.a.flush()
  await c.a.flush()
  assert.equal(c.posts.filter((p) => p.url.endsWith('/snapshots')).length, 1)
  c.a.stop()
})

const tapOf = (label: string, x = 100) => ({ el: 'Button', id: 'b', label, x, y: 100, nx: 250, ny: 125 })

test('RAH-267 health filter: tap and rage labels with a health term in en or ru become [health]; ids stay', async () => {
  const c = await client({ serverUrl: 'https://i.example' })
  const labels = ['Heart rate ##', 'Log my heel pain', 'Plantar Fasciitis', 'Lower back', 'Blood pressure', 'Pregnancy week #', 'Моя пятка болит', 'БОЛЬ в спине', 'Таблетки', 'Беременность', 'Давление', 'Ваш вес', 'Start trial', 'Paint the wall', 'Весь список', 'Месячная подписка', 'Стоп', 'Backup', 'Back', 'Billing period', 'Terms and Conditions']
  for (const l of labels) {
    c.a.tap(tapOf(l))
    c.tick(2000)
  }
  c.a.screenView('next')
  await c.a.flush()
  const got = c.sent().filter((e) => e.type === 'tap').map((e) => e.props?.label)
  assert.deepEqual(got, ['[health]', '[health]', '[health]', '[health]', '[health]', '[health]', '[health]', '[health]', '[health]', '[health]', '[health]', '[health]', 'Start trial', 'Paint the wall', 'Весь список', 'Месячная подписка', 'Стоп', 'Backup', 'Back', 'Billing period', 'Terms and Conditions'])
  assert.ok(c.sent().filter((e) => e.type === 'tap').every((e) => e.props?.id === 'b' && e.props?.el === 'Button'))
  for (let i = 0; i < 3; i++) c.a.tap(tapOf('Knee pain', 100 + i))
  c.tick(2000)
  c.a.screenView('third')
  await c.a.flush()
  const rage = c.sent().find((e) => e.type === 'rage')
  assert.equal(rage?.props?.label, '[health]')
  c.a.stop()
})

test('RAH-267 health filter: digits in labels still become # and redaction runs first', () => {
  const lbl = { type: 'RCTText', tag: 5, memoizedProps: { children: 'x' }, return: null as unknown, child: null, sibling: null, index: 0, stateNode: null }
  const btn = { type: 'RCTView', tag: 5, memoizedProps: { onClick() {}, accessibilityLabel: 'Plan 12 weeks' }, return: null, child: lbl, sibling: null, index: 0, stateNode: null }
  lbl.return = btn
  assert.equal(describeTarget(lbl as never).label, 'Plan ## weeks')
  assert.equal(healthLabel('Plan ## weeks'), 'Plan ## weeks')
  assert.equal(healthLabel('Pulse ## bpm'), '[health]')
})

test('RAH-267 health filter: healthTerms adds whole words and * prefixes; the built-in list always applies', async () => {
  const re = healthPattern(['plantar', 'orthot*', 'стелька'])
  assert.equal(healthLabel('Plantar plate', re), '[health]')
  assert.equal(healthLabel('Custom orthotics', re), '[health]')
  assert.equal(healthLabel('Моя стелька', re), '[health]')
  assert.equal(healthLabel('Plantarium', re), 'Plantarium')
  assert.equal(healthLabel('Knee', re), '[health]')
  const c = await client({ serverUrl: 'https://i.example', healthTerms: ['streak'] })
  c.a.tap(tapOf('My streak'))
  c.tick(2000)
  c.a.tap(tapOf('Ankle'))
  c.tick(2000)
  c.a.screenView('x')
  await c.a.flush()
  assert.deepEqual(c.sent().filter((e) => e.type === 'tap').map((e) => e.props?.label), ['[health]', '[health]'])
  c.a.stop()
})
