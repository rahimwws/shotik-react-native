import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import './hooks.ts'
import type { Storage } from '../src/analytics/core.ts'
import type { KeyedNode, ReplayChunk, ReplayPicture, ReplayUpload, WireEvent } from '../src/analytics/wire.ts'

const { ShotikAnalytics, ShotikAnalyticsRoot, replayWalk, replayWalker, treeHasher, uiFingerprint, fingerprintWalker } = await import('../src/analytics/rn.tsx')
const { AppState } = await import('./stubs/react-native.ts')
const { Analytics } = await import('../src/analytics/core.ts')
const { Replay, MAX_BYTES } = await import('../src/analytics/replay.ts')
const { applyChunk, unpack } = await import('../src/analytics/wire.ts')

const g = globalThis as Record<string, unknown>
g.requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const live: { stop(): void }[] = []
after(() => live.forEach((a) => a.stop()))

// Synthetic host tree: every element has a fiber (string type = host), a rect and children, like React Native's DOM API.
type R = { x: number; y: number; width: number; height: number }
type F = { type: unknown; tag: number; memoizedProps: Record<string, unknown>; return: F | null; child: F | null; sibling: F | null; index: number; stateNode: unknown }
type El = { children: El[]; getBoundingClientRect: () => R; __internalInstanceHandle: F; top?: F }
type Rect = [number, number, number, number] | (() => [number, number, number, number])
const topOf = (e: El) => e.top ?? e.__internalInstanceHandle
function host(type: string, rect: Rect, props: Record<string, unknown> = {}, kids: El[] = []): El {
  const f: F = { type, tag: 5, memoizedProps: props, return: null, child: null, sibling: null, index: 0, stateNode: null }
  const r = () => {
    const [x, y, width, height] = typeof rect === 'function' ? rect() : rect
    return { x, y, width, height }
  }
  const el: El = { children: kids, getBoundingClientRect: r, __internalInstanceHandle: f }
  f.stateNode = el
  kids.forEach((k, i) => Object.assign(topOf(k), { return: f, index: i, sibling: kids[i + 1] ? topOf(kids[i + 1]) : null }))
  f.child = kids[0] ? topOf(kids[0]) : null
  return el
}
// A virtualized-list cell: the CellRenderer composite (cellKey, index, item) above the cell's host view.
function cell(i: number, el: El): El {
  const c: F = { type: Object.assign(function CellRenderer() {}, { displayName: 'CellRenderer' }), tag: 0, memoizedProps: { cellKey: 'k' + i, index: i, item: {} }, return: null, child: el.__internalInstanceHandle, sibling: null, index: 0, stateNode: null }
  el.__internalInstanceHandle.return = c
  el.top = c
  return el
}

const W = 400
const H = 800
const txt = (x: number, y: number, w: number, color = '#111111') => host('RCTText', [x, y, w, 17], { style: { color }, children: 'Anna Petrova 4242' })

// A feed: header, a scroll view of rows (bg, avatar, two text lines, a like button with a label) at offset off, a tab bar.
function feed(seed: number, off: number, liked: Set<number> = new Set(), rows = 40): El {
  const list = Array.from({ length: rows }, (_, i) => {
    const y = 100 - off + i * 88
    return cell(i, host('RCTView', [0, y, 400, 88], { style: { backgroundColor: '#FFFFFF' } }, [
      host('RCTImageView', [16, y + 12, 64, 64], { style: { borderRadius: 12 } }),
      txt(96, y + 14, 160 + ((i * 37 + seed) % 80)),
      txt(96, y + 38, 120 + ((i * 53 + seed) % 100), '#6B6B73'),
      host('RCTView', [320, y + 26, 64, 36], { onClick() {}, style: { backgroundColor: liked.has(i) ? '#E5484D' : '#F2F2F4', borderRadius: 18 } }, [txt(336, y + 35, 32, '#0B0B0C')])
    ]))
  })
  return host('RCTView', [0, 0, W, H], { style: { flex: 1 } }, [
    host('RCTView', [0, 0, 400, 100], { style: { backgroundColor: '#F7F7F8' } }, [host('RCTView', [8, 52, 44, 44], { onClick() {} }, [host('RCTImageView', [18, 62, 24, 24])]), txt(140, 62, 120 + (seed % 40))]),
    host('RCTScrollView', [0, 100, 400, 620], {}, [host('RCTScrollContentView', [0, 100 - off, 400, rows * 88], {}, list)]),
    host('RCTView', [0, 720, 400, 80], { style: { backgroundColor: '#FFFFFF', borderTopWidth: 1 } }, Array.from({ length: 5 }, (_, i) => host('RCTView', [i * 80, 724, 80, 56], { onClick() {} }, [host('RCTImageView', [i * 80 + 28, 730, 24, 24]), txt(i * 80 + 16, 758, 48, i === seed % 5 ? '#007AFF' : '#A3A3AB')])))
  ])
}

// A form or detail screen: header, hero, text, three inputs, a switch row, an error line when shown, two buttons.
function form(seed: number, on = false, err = false): El {
  return host('RCTView', [0, 0, W, H], { style: { flex: 1, backgroundColor: '#FFFFFF' } }, [
    host('RCTView', [0, 0, 400, 100], { style: { backgroundColor: '#F7F7F8' } }, [host('RCTView', [8, 52, 44, 44], { onClick() {} }, [host('RCTImageView', [18, 62, 24, 24])]), txt(140, 62, 100 + (seed % 60))]),
    host('RCTImageView', [16, 116, 368, 180], { style: { borderRadius: 16 } }),
    txt(16, 312, 300), txt(16, 336, 340, '#6B6B73'), txt(16, 356, 220, '#6B6B73'),
    ...[0, 1, 2].map((i) => host('RCTSinglelineTextInputView', [16, 392 + i * 60, 368, 48], { text: 'anna@x.io', style: { backgroundColor: '#F2F2F4', borderRadius: 10 } })),
    host('RCTView', [16, 580, 368, 44], {}, [txt(16, 593, 160), host('RCTSwitch', [324, 586, 52, 32], { onChange() {}, style: { backgroundColor: on ? '#30A46C' : '#E5E5EA', borderRadius: 16 } })]),
    ...(err ? [txt(16, 632, 260, '#E5484D')] : []),
    host('RCTView', [16, 660, 368, 52], { onClick() {}, style: { backgroundColor: '#007AFF', borderRadius: 12 } }, [txt(150, 677, 68, '#FFFFFF')]),
    host('RCTView', [16, 720, 368, 44], { onClick() {} }, [txt(160, 733, 48, '#007AFF')])
  ])
}

const walk = (root: El) => {
  const w = replayWalk(root as never, W, H)!
  return { screen: '', w: W, h: H, ...w }
}
const nodeAt = (w: { nodes: KeyedNode[] }, kind: string, x: number) => w.nodes.find((n) => n[1] === kind && n[2] === x)!

test('replay walk: stable keys, list rows keyed by item index, content space inside scroll views, scroll offsets', () => {
  const a = walk(feed(1, 0))
  const b = walk(feed(1, 300))
  const scroller = a.nodes.find((n) => n[1] === 's')!
  assert.deepEqual(scroller.slice(1, 6), ['s', 0, 100, 400, 620])
  assert.deepEqual(a.scroll, [{ node: scroller[0], y: 0 }])
  assert.deepEqual(b.scroll, [{ node: scroller[0], y: 300 }])
  const rowBg = (w: typeof a, i: number) => w.nodes.find((n) => n[1] === 'v' && n[8] === scroller[0] && n[3] === i * 88)
  assert.ok(rowBg(a, 2) && rowBg(b, 6), 'row nodes carry the scroll key and content coordinates')
  assert.equal(rowBg(a, 4)![0], rowBg(b, 4)![0], 'a row keeps its key when the list scrolls')
  assert.deepEqual(rowBg(a, 4), rowBg(b, 4), 'and its coordinates: only the offset moved')
  assert.ok(!b.nodes.some((n) => n[8] === scroller[0] && n[3] < 300 - 400 - 1), 'content above the band is pruned')
  assert.ok(a.nodes.every((n) => n[3] - (n[8] ? 0 : 0) > -400 - 88), 'band is the window plus half a window each side')
  const keys = new Set(a.nodes.map((n) => n[0]))
  assert.equal(keys.size, a.nodes.length, 'keys are unique')
  assert.ok(a.nodes.every((n) => /^[0-9a-z]{1,7}$/.test(n[0])))
  const tab = nodeAt(a, 'b', 160)
  assert.equal(tab[0], nodeAt(walk(feed(9, 500)), 'b', 160)[0], 'chrome keys are stable across content changes')
  assert.equal(tab.length, 6, 'trailing absent slots are left out')
})

test('replay walk privacy: masked subtrees, secure inputs and web views are one box; text is a bar; nothing of the text leaves', () => {
  const root = host('RCTView', [0, 0, W, H], {}, [
    host('RCTView', [0, 0, 400, 200], { nativeID: 'shotik-mask' }, [txt(10, 10, 100), host('RCTView', [0, 50, 400, 40], { style: { backgroundColor: '#FF0000' } })]),
    host('RCTSinglelineTextInputView', [0, 210, 400, 44], { secureTextEntry: true, text: 'hunter2' }),
    host('RNCWebView', [0, 260, 400, 300], { source: { uri: 'https://x.io/?token=abc' } }, [host('RCTView', [0, 260, 400, 40], { style: { backgroundColor: '#00FF00' } })]),
    host('RCTSinglelineTextInputView', [0, 570, 400, 44], { text: 'anna@x.io', style: { backgroundColor: '#F2F2F4' } }),
    txt(10, 620, 200)
  ])
  const w = walk(root)
  assert.deepEqual(w.nodes.map((n) => n[1]), ['m', 'm', 'w', 'n', 't'])
  assert.deepEqual(w.nodes[4].slice(1), ['t', 10, 620, 200, 17, '#111111'])
  const json = JSON.stringify(w)
  assert.ok(!/Anna|4242|hunter|anna|token|x\.io/.test(json), json)
})

// Applies chunks in order (PROTOCOL.md 4.7) and returns the final picture.
const play = (chunks: ReplayChunk[]) => chunks.reduce<ReplayPicture | null>((p, c) => applyChunk(p, c), null)

// Release gate for the replay SDK (Captain, 2026-11-28): npm publishing waits for this test on main.
test('replay privacy: a TextInput value never appears in a replay frame or upload, masked or not, through keyframes and diffs', async () => {
  const typed = (v: string) => {
    const input = (y: number, p: Record<string, unknown> = {}) => host('RCTSinglelineTextInputView', [16, y, 368, 48], { value: v, defaultValue: v, text: v, placeholder: v, accessibilityLabel: v, style: { backgroundColor: '#F2F2F4', borderRadius: 10 }, ...p }, [host('RCTRawText', [24, y + 14, 200, 17], { text: v })])
    return host('RCTView', [0, 0, W, H], {}, [
      input(100),
      host('RCTMultilineTextInputView', [16, 160, 368, 96], { value: v, text: v }),
      input(270, { secureTextEntry: true }),
      host('RCTView', [0, 330, 400, 60], { shotikMask: true }, [input(336)]),
      host('RCTView', [0, 400, 400, 60], { nativeID: 'shotik-mask' }, [input(406)]),
      host('RCTText', [16, 480, 300, 17], { style: { color: '#111111' } }, [host('RCTRawText', [16, 480, 300, 17], { text: v })])
    ])
  }
  const s = await client({ snapshots: 1 })
  s.a.screenView('signup')
  s.a.replayFrame({ ...walk(typed('anna.petrova@mail.ru')), screen: 'signup' })
  s.tick(1000)
  s.a.replayFrame({ ...walk(typed('anna.petrova@mail.ru hunter2 +7 916 555 42 42')), screen: 'signup' })
  const up = await s.replay()
  const bodies = s.posts.filter((p) => p.url.endsWith('/replay')).map((p) => p.body)
  assert.ok(bodies.length >= 1 && up.flatMap((u) => u.chunks).length >= 1, 'replay was sent')
  for (const b of bodies) assert.ok(!/anna|petrova|mail|hunter|916|555|42/i.test(b), b)
  const pic = play(up.flatMap((u) => u.chunks))!
  assert.deepEqual(pic.nodes.map((n) => n[1]), ['n', 'n', 'm', 'm', 'm', 't'], 'inputs are empty boxes, the secure input and both masked views one box, the text a bar')
  assert.ok(!/anna|hunter|916/.test(JSON.stringify(pic)))
})

test('forget: drops what is on the device, asks the server to delete the install, then starts over as a new install', async () => {
  const s = await client({ snapshots: 1, status: (url) => (url.endsWith('/forget') && !ok ? 503 : 200) })
  let ok = false
  s.a.screenView('feed')
  s.a.replayFrame({ ...walk(feed(1, 0)), screen: 'feed' })
  const old = s.a.ids.anonymousId
  assert.equal(await s.a.forget(), false, 'server unreachable')
  assert.equal(s.a.ids.anonymousId, old, 'the id is kept for the retry')
  ok = true
  assert.equal(await s.a.forget(), true)
  const asks = s.posts.filter((p) => p.url.endsWith('/forget'))
  assert.deepEqual(asks.map((p) => JSON.parse(p.body).anonymousId), [old, old])
  assert.notEqual(s.a.ids.anonymousId, old, 'a new anonymous install')
  await s.a.flush()
  const rest = s.posts.filter((p) => !p.url.endsWith('/forget'))
  assert.ok(rest.every((p) => !p.body.includes(old) && !p.url.endsWith('/replay') && !p.url.endsWith('/snapshots')), 'nothing recorded before forget is sent afterwards')
})

test('replay diff (conformance 27): one recolored, one removed, one moved node and a scroll make one diff that rebuilds the picture', () => {
  const R = new Replay()
  const t = 1_000_000
  const one = walk(feed(2, 0))
  const k = R.frame('s_1', true, { ...one, screen: 'feed' }, t)!
  assert.ok(k.keyframe && !k.diff)
  assert.equal(R.frame('s_1', true, { ...walk(feed(2, 0)), screen: 'feed' }, t + 1000), null, 'an unchanged walk builds nothing')
  const two = walk(feed(2, 176, new Set([3])))
  const tabs = two.nodes.findIndex((n) => n[1] === 'v' && n[3] === 720)
  const tabKey = two.nodes[tabs][0]
  two.nodes[tabs] = [tabKey, 'v', 0, 716, 400, 80, '#FFFFFF']
  const gone = two.nodes.findIndex((n) => n[1] === 'i' && n[2] === 18)
  two.nodes.splice(gone, 1)
  const d = R.frame('s_1', true, { ...two, screen: 'feed' }, t + 2000)!
  assert.ok(d.diff && !d.keyframe)
  assert.equal(d.seq, 2)
  assert.deepEqual(d.diff.rm, [one.nodes[gone][0]])
  assert.deepEqual(d.diff.mv, [[tabKey, 0, 716]])
  const runs = d.diff.add!.flatMap((r) => r.nodes)
  const kept = runs.filter((n) => n[3] < 13 * 88)
  assert.deepEqual(kept.map((n) => [n[1], n[6]]), [['b', '#E5484D']], 'of the rows already there only the recolored like button is sent: scrolled rows keep their content coordinates')
  assert.equal(runs.length - kept.length, 12, 'plus the two rows the scroll revealed')
  assert.equal(d.scroll!.length, 1)
  assert.equal(d.scroll![0].y, 176)
  const pic = play([k, d])!
  assert.deepEqual(pic.nodes, two.nodes, 'applying the diff gives the second walk, in draw order')
  assert.deepEqual(pic.scroll, { [d.scroll![0].node]: { x: 0, y: 176 } })
  const three = walk(form(1))
  const k2 = R.frame('s_1', true, { ...three, screen: 'signup' }, t + 3000)!
  assert.ok(k2.keyframe, 'a new screen is a keyframe')
  const four = walk(feed(7, 0))
  assert.ok(R.frame('s_1', true, { ...four, screen: 'signup' }, t + 4000)!.keyframe, 'a diff changing > 60% of the nodes is a keyframe')
  const s2 = R.frame('s_2', true, { ...four, screen: 'signup' }, t + 5000)!
  assert.deepEqual([s2.seq, !!s2.keyframe], [1, true], 'a new session starts a new picture at seq 1')
})

test('replay diff: new nodes are inserted after their predecessor, so overlays and revealed rows keep draw order', () => {
  const R = new Replay()
  const a = walk(form(3))
  const b = walk(form(3, true, true))
  const k = R.frame('s', true, { ...a, screen: 'f' }, 1)!
  const d = R.frame('s', true, { ...b, screen: 'f' }, 1001)!
  assert.deepEqual(play([k, d])!.nodes, b.nodes)
  const c = walk(form(3))
  assert.deepEqual(play([k, d, R.frame('s', true, { ...c, screen: 'f' }, 2001)!])!.nodes, c.nodes)
})

const mem = (): Storage & { m: Map<string, string> } => {
  const m = new Map<string, string>()
  return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v), remove: async (k) => void m.delete(k) }
}

// A core client on a fake clock recording every upload; replay() returns the replay bodies sent so far.
async function client(opts: { snapshots?: number; status?: (url: string) => number; storage?: Storage; replay?: false | { wifiOnly?: boolean }; wifi?: () => Promise<boolean> } = {}) {
  let t = 1_800_000_000_000
  const posts: { url: string; body: string; status: number }[] = []
  const fetcher = (async (u: unknown, init?: RequestInit) => {
    const url = String(u)
    const status = opts.status?.(url) ?? 200
    posts.push({ url, body: String(init?.body), status })
    return new Response('{}', { status })
  }) as typeof fetch
  const a = new Analytics({ appKey: 'spk_x', serverUrl: 'http://s', storage: opts.storage ?? mem(), now: () => t, flushMs: 60_000, fetch: fetcher, snapshots: opts.snapshots ?? 0, replay: opts.replay, wifi: opts.wifi })
  await a.whenReady()
  live.push(a)
  const sent = (path: string) => posts.filter((p) => p.url.endsWith(path) && p.status === 200)
  const replay = async (): Promise<(ReplayUpload & { bytes: number })[]> => (await a.flush(), sent('/replay').map((p) => ({ ...(JSON.parse(p.body) as ReplayUpload), bytes: p.body.length })))
  const events = async (): Promise<WireEvent[]> => (await a.flush(), sent('/events').flatMap((p) => unpack(JSON.parse(p.body)).events))
  return { a, posts, replay, events, tick: (ms: number) => void (t += ms), now: () => t }
}

test('replay upload (conformance 28): a sampled session sends as it goes; an unsampled one only after a signal, ring first; 403 stops', async () => {
  const s = await client({ snapshots: 1 })
  s.a.screenView('feed')
  assert.equal(s.a.replayFrame({ ...walk(feed(1, 0)), screen: 'feed' }), true)
  s.tick(1000)
  s.a.replayFrame({ ...walk(feed(1, 300)), screen: 'feed' })
  const up = await s.replay()
  assert.deepEqual(up.map((u) => [u.why, u.chunks.map((c) => c.seq)]), [['sample', [1, 2]]])
  assert.equal(up[0].a, s.a.ids.anonymousId)
  assert.equal(up[0].chunks[0].sess, s.a.ids.sessionId)

  const u = await client()
  u.a.screenView('feed')
  for (let i = 0; i < 90; i++) {
    u.a.replayFrame({ ...walk(feed(1, i * 40)), screen: 'feed' })
    u.tick(1000)
  }
  assert.deepEqual(await u.replay(), [], 'calm: nothing leaves')
  for (let i = 0; i < 3; i++) (u.a.tap({ el: 'Row', id: 'row', x: 100, y: 300, nx: 250, ny: 375 }), u.tick(150))
  u.tick(1600)
  const rel = await u.replay()
  assert.equal(rel.length, 1)
  assert.equal(rel[0].why, 'rage')
  const ch = rel[0].chunks
  assert.ok(ch[0].keyframe, 'the released ring starts at a keyframe')
  const age = u.now() - ch[0].t
  assert.ok(age >= 30_000 && age <= 50_000, 'the last 30 s from the keyframe before them (re-keyed every 15 s): ' + age)
  assert.deepEqual(ch.map((c) => c.seq), Array.from({ length: ch.length }, (_, i) => ch[0].seq + i), 'consecutive from the keyframe')
  const pic = play(ch)!
  assert.deepEqual(pic.nodes, walk(feed(1, 89 * 40)).nodes, 'the released chunks rebuild the last picture')
  u.a.replayFrame({ ...walk(feed(1, 5000)), screen: 'feed' })
  u.tick(1000)
  assert.equal((await u.replay()).length, 2, 'chunks in the 5 s after a signal follow it')

  const q = await client({ snapshots: 1, status: (url) => (url.endsWith('/replay') ? 403 : 200) })
  q.a.replayFrame({ ...walk(feed(1, 0)), screen: 'feed' })
  await q.a.flush()
  assert.equal(q.a.replayOn, false, '403: replay off until the next launch')
  assert.equal(q.a.replayFrame({ ...walk(feed(1, 300)), screen: 'feed' }), false)
  await q.a.flush()
  assert.equal(q.posts.filter((p) => p.url.endsWith('/replay')).length, 1)
})

test('replay signals: dead, unresponsive and error taps and errors release the ring; responded taps do not; replay: false captures nothing', async () => {
  const why = async (act: (c: Awaited<ReturnType<typeof client>>) => void) => {
    const c = await client()
    c.a.screenView('feed')
    c.a.replayFrame({ ...walk(feed(1, 0)), screen: 'feed' })
    c.tick(500)
    act(c)
    c.tick(1600)
    return (await c.replay()).map((u) => u.why)
  }
  const tp = { el: 'Button', id: 'b', x: 1, y: 1, nx: 1, ny: 1 }
  assert.deepEqual(await why((c) => c.a.tap({ ...tp, dead: true })), ['dead'])
  assert.deepEqual(await why((c) => c.a.tap(tp)), ['unresponsive'])
  assert.deepEqual(await why((c) => (c.a.tap(tp), c.tick(100), c.a.netStart(), c.tick(300), c.a.net('GET', 'https://api.x.io/v1/save', 500, 300))), ['errtap'])
  assert.deepEqual(await why((c) => c.a.error(new Error('boom'))), ['error'])
  assert.deepEqual(await why((c) => (c.a.tap(tp), c.tick(200), c.a.netStart())), [])
  assert.deepEqual(await why((c) => (c.a.tap(tp), c.tick(200), c.a.screenView('detail'))), [])
  assert.deepEqual(await why((c) => (c.a.tap({ ...tp, input: true }))), [])
  const off = await client({ snapshots: 1, replay: false })
  assert.equal(off.a.replayFrame({ ...walk(feed(1, 0)), screen: 'feed' }), false)
})

test('replay ring stays <= 1 MB and starts at a keyframe; a crash persists it and the next launch sends it', async () => {
  const R = new Replay()
  let t = 0
  for (let i = 0; i < 400; i++) R.frame('s', false, { ...walk(feed(i, (i % 7) * 900)), screen: 'feed' + (i % 2) }, (t += 50))
  assert.ok(R.ringBytes <= MAX_BYTES, R.ringBytes + ' bytes')
  assert.ok(R.ringBytes > MAX_BYTES / 2)
  R.signal('rage', t)
  assert.ok(R.out[0].key)

  const st = mem()
  const c = await client({ storage: st })
  c.a.screenView('pay')
  c.a.replayFrame({ ...walk(form(1)), screen: 'pay' })
  c.tick(1000)
  c.a.replayFrame({ ...walk(form(1, true)), screen: 'pay' })
  c.a.error(new Error('fatal'), true)
  await sleep(0)
  const saved = JSON.parse(st.m.get('shotik.analytics.replay')!)
  assert.equal(saved.why, 'crash')
  assert.equal(saved.chunks.length, 2)
  c.a.stop()
  const next = await client({ storage: st })
  const up = await next.replay()
  assert.deepEqual(up.map((u) => [u.why, u.chunks.length, !!u.chunks[0].keyframe]), [['crash', 2, true]])
  assert.equal(st.m.has('shotik.analytics.replay'), false)
})

test('replay Wi-Fi only: held off Wi-Fi, sent on it; consent pending holds, denied drops', async () => {
  let onWifi = false
  const c = await client({ snapshots: 1, replay: { wifiOnly: true }, wifi: async () => onWifi })
  c.a.replayFrame({ ...walk(feed(1, 0)), screen: 'feed' })
  assert.deepEqual(await c.replay(), [])
  onWifi = true
  assert.equal((await c.replay()).length, 1)
  const p = await client({ snapshots: 1 })
  p.a.setConsent('pending')
  p.a.replayFrame({ ...walk(feed(1, 0)), screen: 'feed' })
  assert.deepEqual(await p.replay(), [])
  p.a.setConsent('denied')
  assert.equal(p.a.replayOn, false)
  p.a.setConsent('granted')
  assert.deepEqual(await p.replay(), [], 'denied dropped what was held')
})

// A synthetic 3-minute session: 12 screens of 15 s (6 feeds, 6 forms); on a feed 3 scrolls of ~3/4 of a screen and 2
// likes, on a form 4 taps that flip a switch or show an error; each tap captured at +300 ms and again at +1 s.
async function session(opts: { snapshots: number; rage?: boolean }) {
  const c = await client({ snapshots: opts.snapshots })
  let caps = 0
  let last = -Infinity
  const cap = (root: El, screen: string, at: number) => {
    c.tick(at)
    assert.ok(c.now() - last >= 1000, 'at most one capture per second')
    last = c.now()
    caps++
    c.a.replayFrame({ ...walk(root), screen })
  }
  const tap = () => (c.a.tap({ el: 'Button', id: 'b', x: 1, y: 1, nx: 1, ny: 1 }), c.a.netStart())
  for (let s = 0; s < 12; s++) {
    const start = c.now()
    const name = (s % 2 ? 'form' : 'feed') + s
    c.a.screenView(name)
    if (s % 2 === 0) {
      const liked = new Set<number>()
      let off = 0
      cap(feed(s, off), name, 1000)
      for (let k = 0; k < 3; k++) {
        off += 600
        cap(feed(s, off, liked), name, 2500)
        tap()
        liked.add(Math.floor(off / 88) + 2)
        cap(feed(s, off, liked), name, 1000)
        cap(feed(s, off, liked), name, 1000)
      }
    } else {
      let on = false
      cap(form(s), name, 1000)
      for (let k = 0; k < 4; k++) {
        tap()
        on = !on
        cap(form(s, on, k === 2), name, 1300)
        cap(form(s, on, k === 2), name, 1000)
      }
    }
    if (opts.rage && s === 8) for (let i = 0; i < 3; i++) (c.a.tap({ el: 'Row', id: 'r', x: 9, y: 9, nx: 9, ny: 9 }), c.tick(100))
    c.tick(15_000 - (c.now() - start))
  }
  const up = await c.replay()
  return { bytes: up.reduce((n, u) => n + u.bytes, 0), up, caps, ms: c.now() - 1_800_000_000_000 }
}

test('replay bytes budget: <= 150 KB for a synthetic 3-minute sampled session; 0 for a calm unsampled one', async () => {
  const s = await session({ snapshots: 1 })
  assert.ok(s.ms >= 180_000)
  const keys = s.up.flatMap((u) => u.chunks).filter((c) => c.keyframe).length
  const diffs = s.up.flatMap((u) => u.chunks).length - keys
  console.log('replay: ' + (s.bytes / 1024).toFixed(1) + ' KB for a ' + s.ms / 1000 + ' s sampled session (' + keys + ' keyframes, ' + diffs + ' diffs, ' + s.caps + ' captures)')
  assert.equal(keys, 12)
  assert.ok(s.bytes <= 150 * 1024, (s.bytes / 1024).toFixed(1) + ' KB')
  const calm = await session({ snapshots: 0 })
  assert.equal(calm.bytes, 0)
  const rage = await session({ snapshots: 0, rage: true })
  console.log('replay: ' + (rage.bytes / 1024).toFixed(1) + ' KB released by one rage in an unsampled session')
  assert.ok(rage.bytes > 0 && rage.bytes < s.bytes)
  assert.ok(rage.up[0].chunks[0].keyframe)
})

test('replay capture budget: walk plus diff <= 2 ms on a synthetic tree of ~1500 host views', () => {
  const R = new Replay()
  const deep = (off: number) => feed(3, off, new Set(), 240)
  const trees = [0, 300, 600, 900, 1200].map(deep)
  let count = 0
  const visit = (e: El): void => void (count++, e.children.forEach(visit))
  visit(trees[0])
  assert.ok(count >= 1400, count + ' host views')
  let t = 0
  const capture = (i: number) => R.frame('s', true, { ...walk(trees[i % trees.length]), screen: 'feed' }, (t += 1000))
  for (let i = 0; i < 50; i++) capture(i)
  let best = Infinity
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now()
    for (let i = 0; i < 100; i++) capture(i)
    best = Math.min(best, (performance.now() - t0) / 100)
  }
  const n = walk(trees[0]).nodes.length
  console.log('replay capture ' + best.toFixed(3) + ' ms (walk + diff + encode) over ' + count + ' host views, ' + n + ' nodes in the band (V8; Hermes is slower, captures space themselves at 500 x their ms)')
  assert.ok(best <= 2, best.toFixed(3) + ' ms')
  R.out = []
})

// React Native glue: ShotikAnalytics on a memory store; events() flushes and returns every event sent so far.
async function boot(extra: Record<string, unknown> = {}) {
  const batches: ReturnType<typeof unpack>[] = []
  const replays: ReplayUpload[] = []
  const store = new Map<string, string>()
  const fetcher = (async (u: unknown, init?: RequestInit) => {
    if (String(u).endsWith('/events')) batches.push(unpack(JSON.parse(String(init?.body))))
    if (String(u).endsWith('/replay')) replays.push(JSON.parse(String(init?.body)))
    return new Response('{}')
  }) as typeof fetch
  AppState.currentState = 'active'
  const a = ShotikAnalytics.init({ appKey: 'spk_x', serverUrl: 'http://shotik.local:8787', flushMs: 60_000, fetch: fetcher, storage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v), remove: async (k) => void store.delete(k) }, ...extra })
  await a.whenReady()
  const events = async () => (await a.flush(), batches.flatMap((b) => b.events))
  return { a, events, replays }
}
type Root = Record<string, (e: unknown, c?: boolean) => void> & { componentDidMount(): void; componentWillUnmount(): void; root: unknown }
const mount = () => new ShotikAnalyticsRoot({}) as unknown as Root
type P = { pageX: number; pageY: number; identifier?: number }
const ev = (target: F, p: P, touches: P[], changed?: P[]) => ({ nativeEvent: { ...p, touches, changedTouches: changed ?? [p] }, _targetInst: target })
const pt = (x: number, y: number, identifier = 1): P => ({ pageX: x, pageY: y, identifier })

// A fake clock for the root's own timing (Date.now), restored after fn.
async function clocked<T>(fn: (tick: (ms: number) => void) => Promise<T> | T): Promise<T> {
  const real = Date.now
  let t = real()
  Date.now = () => t
  try {
    return await fn((ms) => void (t += ms))
  } finally {
    Date.now = real
  }
}

test('gestures (conformance 25): long press, swipe, pan and pinch become one gesture event each; long presses are no longer dropped', async () => {
  const { events } = await boot()
  ShotikAnalytics.screen('home')
  const root = mount()
  const card = host('RCTView', [0, 200, 400, 200], { testID: 'card', onClick() {} })
  host('RCTView', [0, 0, W, H], {}, [card])
  const f = card.__internalInstanceHandle
  await clocked((tick) => {
    const touch = (moves: [number, number, number][], end: [number, number]) => {
      root.onStart(ev(f, pt(200, 300), [pt(200, 300)]))
      for (const [ms, x, y] of moves) (tick(ms), root.onMove(ev(f, pt(x, y), [pt(x, y)])))
      root.onEnd(ev(f, pt(...end), []))
    }
    touch([[350, 201, 300], [350, 200, 301]], [200, 300])
    touch([[1600, 200, 300]], [201, 301])
    touch([[80, 160, 302], [70, 120, 304]], [120, 304])
    touch([[300, 240, 330], [300, 280, 360]], [280, 360])
    root.onStart(ev(f, pt(150, 300, 1), [pt(150, 300, 1)]))
    tick(20)
    root.onStart(ev(f, pt(250, 300, 2), [pt(150, 300, 1), pt(250, 300, 2)], [pt(250, 300, 2)]))
    tick(200)
    root.onMove(ev(f, pt(125, 300, 1), [pt(125, 300, 1), pt(275, 300, 2)]))
    tick(100)
    root.onEnd(ev(f, pt(275, 300, 2), [pt(125, 300, 1)], [pt(275, 300, 2)]))
    root.onEnd(ev(f, pt(125, 300, 1), [], [pt(125, 300, 1)]))
    tick(50)
    touch([[90, 202, 300]], [202, 300])
  })
  root.componentWillUnmount()
  ShotikAnalytics.stop()
  const ev2 = await events()
  const gs = ev2.filter((e) => e.type === 'gesture').map((e) => e.props!)
  assert.deepEqual(gs.map((p) => [p.k, p.dir, p.dx, p.dy, p.ms, p.el, p.id, p.sc]), [
    ['long', undefined, 0, 0, 700, 'Pressable#card', 'card', undefined],
    ['long', undefined, 1, 1, 1600, 'Pressable#card', 'card', undefined],
    ['swipe', 'left', -80, 4, 150, 'Pressable#card', 'card', undefined],
    ['pan', 'right', 80, 60, 600, 'Pressable#card', 'card', undefined],
    ['pinch', 'out', 0, 0, 320, 'Pressable#card', 'card', 1.5]
  ])
  assert.deepEqual(Object.keys(gs[4]), ['k', 'dir', 'dx', 'dy', 'ms', 'el', 'id', 'sc'])
  assert.equal(ev2.filter((e) => e.type === 'tap').length, 1, 'only the quick still touch is a tap')
  assert.ok(!JSON.stringify(gs).includes('300'), 'no positions')
})

test('scroll (conformance 26): a paging carousel settles at page 2 once; a vertical drag in a vertical list is a scroll, not a gesture; a cancel by the native scroll view still counts', async () => {
  const { events } = await boot()
  ShotikAnalytics.screen('paywall')
  const root = mount()
  let hx = 0
  let vy = 0
  const plan = host('RCTView', () => [40 - hx, 220, 320, 260])
  const pager = host('RCTScrollView', [0, 200, 400, 300], { horizontal: true, pagingEnabled: true, testID: 'plans' }, [host('RCTScrollContentView', () => [-hx, 200, 1200, 300], {}, [plan])])
  const row = host('RCTView', () => [0, 600 - vy, 400, 88])
  const list = host('RCTScrollView', [0, 500, 400, 300], {}, [host('RCTScrollContentView', () => [0, 500 - vy, 400, 3000], {}, [row])])
  host('RCTView', [0, 0, W, H], {}, [pager, list])
  const swipe = (f: F, from: [number, number], to: [number, number], cancel = false) => {
    root.onStart(ev(f, pt(...from), [pt(...from)]))
    root.onMove(ev(f, pt(...to), [pt(...to)]))
    ;(cancel ? root.onCancel : root.onEnd)(ev(f, pt(...to), []))
  }
  swipe(pager.children[0].children[0].__internalInstanceHandle, [300, 350], [100, 352])
  hx = 800
  await sleep(1000)
  swipe(pager.children[0].children[0].__internalInstanceHandle, [300, 350], [290, 351], true)
  await sleep(1000)
  swipe(row.__internalInstanceHandle, [200, 700], [195, 600])
  vy = 1200
  await sleep(1000)
  swipe(row.__internalInstanceHandle, [200, 700], [200, 694], true)
  vy = 1500
  await sleep(1000)
  root.componentWillUnmount()
  const all = await events()
  ShotikAnalytics.stop()
  const sc = all.filter((e) => e.type === 'scroll')
  assert.deepEqual(sc.map((e) => e.props), [
    { el: 'ScrollView#plans', id: 'plans', off: 800, len: 1200, vis: 400, hz: 1, pg: 2 },
    { el: 'ScrollView', id: sc[1]?.props?.id, off: 1200, len: 3000, vis: 300 },
    { el: 'ScrollView', id: sc[1]?.props?.id, off: 1500, len: 3000, vis: 300 }
  ])
  assert.match(String(sc[1].props!.id), /^h[0-9a-z]+$/)
  assert.ok(sc.every((e) => e.screen === 'paywall'))
  assert.equal(all.filter((e) => e.type === 'gesture').length, 0)
  assert.equal(all.find((e) => e.type === 'leave'), undefined)
})

test('root replay captures: a keyframe after a screen change, at most one capture per second through a 3 s tap storm, perf on close', async () => {
  const { a, events, replays } = await boot({ snapshots: 1 })
  const root = mount()
  let liked = new Set<number>()
  const tree = () => feed(1, 0, liked)
  let current = tree()
  root.root = { get children() { return current.children }, getBoundingClientRect: () => current.getBoundingClientRect(), __internalInstanceHandle: current.__internalInstanceHandle }
  root.componentDidMount()
  const calls: number[] = []
  const orig = a.replayFrame.bind(a)
  a.replayFrame = (w) => (calls.push(Date.now()), orig(w))
  ShotikAnalytics.screen('feed')
  await sleep(700)
  assert.equal(calls.length, 1, 'the screen keyframe')
  const btn = current.children[1].children[0].children[2].children[3].__internalInstanceHandle
  const t0 = Date.now()
  while (Date.now() - t0 < 3000) {
    liked = new Set([liked.size])
    current = tree()
    root.onStart(ev(btn, pt(350, 300), [pt(350, 300)]))
    root.onEnd(ev(btn, pt(350, 300), []))
    await sleep(200)
  }
  await sleep(1400)
  const storm = calls.filter((t) => t >= t0)
  assert.ok(storm.length >= 2 && storm.length <= 5, storm.length + ' captures in ' + (Date.now() - t0) + ' ms')
  for (let i = 1; i < calls.length; i++) assert.ok(calls[i] - calls[i - 1] >= 995, 'spaced by >= 1 s: ' + (calls[i] - calls[i - 1]))
  await events()
  AppState.emit('background')
  root.componentWillUnmount()
  const all = await events()
  ShotikAnalytics.stop()
  assert.ok(replays.length >= 1 && replays[0].why === 'sample' && replays[0].chunks[0].keyframe)
  const close = all.filter((e) => e.type === 'close').at(-1)!
  const perf = close.props!.perf as Record<string, number>
  assert.ok(perf.tap > 0 && perf.walk > 0, JSON.stringify(perf))
  assert.ok(perf.rb > 0 && perf.eb > 0, JSON.stringify(perf))
  assert.equal(perf.fp, undefined, 'no fingerprint walk ran (no fiber root)')
  console.log('perf on close ' + JSON.stringify(perf))
})

test('touch-end budget: tap path < 0.1 ms p95 and gesture end <= 0.5 ms p95 over 1000 synthetic touches', async () => {
  await boot()
  ShotikAnalytics.screen('home')
  const root = mount()
  const btn = host('RCTView', [0, 200, 400, 60], { onClick() {}, accessibilityLabel: 'Go' }, [txt(10, 210, 40)])
  let top = btn
  for (let i = 0; i < 20; i++) top = host('RCTView', [0, 0, W, H], { style: { flex: 1 } }, [top])
  const f = btn.children[0].__internalInstanceHandle
  const p95 = (move: boolean) => {
    const out: number[] = []
    for (let i = 0; i < 1200; i++) {
      root.onStart(ev(f, pt(100, 220), [pt(100, 220)]))
      if (move) root.onMove(ev(f, pt(20, 222), [pt(20, 222)]))
      const t0 = performance.now()
      root.onEnd(ev(f, move ? pt(20, 222) : pt(100, 220), []))
      if (i >= 200) out.push(performance.now() - t0)
    }
    return out.sort((x, y) => x - y)[Math.ceil(out.length * 0.95) - 1]
  }
  const tap = p95(false)
  const gesture = p95(true)
  root.componentWillUnmount()
  ShotikAnalytics.stop()
  console.log('touch end p95: tap ' + (tap * 1000).toFixed(1) + ' µs, gesture ' + (gesture * 1000).toFixed(1) + ' µs')
  assert.ok(tap < 0.1, 'tap ' + tap)
  assert.ok(gesture <= 0.5, 'gesture ' + gesture)
})


const pct95 = (a: number[]) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.95))]

test('sliced walks: a capture and a fingerprint stepped a few nodes at a time match one walk; slices stay under 1 ms', () => {
  const root = feed(3, 120)
  const whole = replayWalk(root as never, W, H)!
  const w = replayWalker(root as never, W, H)!
  let slices = 1
  while (!w.step(performance.now())) slices++
  assert.ok(slices > 20, slices + ' slices')
  assert.deepEqual(w.result(), whole)
  const top = { child: topOf(root) } as never
  const fp = uiFingerprint(top, W, H)
  const fw = fingerprintWalker(top, W, H)!
  let fs = 1
  while (!fw.step(performance.now())) fs++
  assert.ok(fs > 1, fs + ' fingerprint slices')
  assert.ok(fp && fp.n > 0)
  assert.deepEqual(fw.result(), fp)
  const ms: number[] = []
  for (let r = 0; r < 20; r++) {
    const s = replayWalker(feed(r, r * 40) as never, W, H)!
    for (let done = false; !done; ) {
      const t0 = performance.now()
      done = s.step(t0 + 0.8)
      ms.push(performance.now() - t0)
    }
  }
  console.log('walk slice p95 ' + pct95(ms).toFixed(3) + ' ms over ' + ms.length + ' slices')
  assert.ok(pct95(ms) <= 1, 'slice p95 ' + pct95(ms))
})

test('dirty-only captures: an unchanged tree reuses its subtrees; a re-rendered row is walked again and the capture matches a full walk', () => {
  const root = feed(1, 0, new Set(), 12)
  const hashes = () => {
    const h = treeHasher({ child: topOf(root) } as never)!
    h.step(Infinity)
    return h.result()
  }
  const run = (prev: Parameters<typeof replayWalker>[3]) => {
    const w = replayWalker(root as never, W, H, prev)!
    w.step(Infinity)
    return w
  }
  const first = run({ hashes: hashes(), prev: null })
  assert.equal(first.reused(), 0)
  const total = first.result().nodes.length
  const again = run({ hashes: hashes(), prev: first.kept })
  assert.deepEqual(again.result(), first.result())
  assert.ok(again.reused() > total * 0.8, again.reused() + ' of ' + total + ' reused')
  const like = root.children[1].children[0].children[2].children[3].__internalInstanceHandle
  like.memoizedProps = { ...like.memoizedProps, style: { backgroundColor: '#E5484D', borderRadius: 18 } }
  const third = run({ hashes: hashes(), prev: again.kept })
  assert.deepEqual(third.result(), replayWalk(root as never, W, H))
  assert.ok(third.result().nodes.some((n) => n[6] === '#E5484D'), 'the re-rendered like button is in the capture')
  assert.ok(third.reused() > 0 && third.reused() < again.reused(), third.reused() + ' reused after one row changed')
  const moved = run({ hashes: hashes(), prev: third.kept })
  assert.deepEqual(moved.result(), third.result())
})
