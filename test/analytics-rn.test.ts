import { test } from 'node:test'
import assert from 'node:assert/strict'
import './hooks.ts'

const { describeTarget, ShotikAnalytics, ShotikAnalyticsRoot, ShotikMask, uiFingerprint } = await import('../src/analytics/rn.tsx')
const { AppState } = await import('./stubs/react-native.ts')
const { unpack } = await import('../src/analytics/wire.ts')
const { SDK_VERSION } = await import('../src/analytics/core.ts')

const g = globalThis as Record<string, unknown>
g.requestAnimationFrame ??= (f: () => void) => setTimeout(f, 0)

// ShotikAnalytics.init on a memory store with recorded uploads. events() flushes and returns every event sent so far.
async function boot(extra: Record<string, unknown> = {}) {
  const batches: ReturnType<typeof unpack>[] = []
  const store = new Map<string, string>()
  const fetcher = (async (u: unknown, init?: RequestInit) => {
    if (String(u).endsWith('/events')) batches.push(unpack(JSON.parse(String(init?.body))))
    return new Response('{}')
  }) as typeof fetch
  AppState.currentState = 'active'
  const a = ShotikAnalytics.init({ appKey: 'spk_x', serverUrl: 'http://shotik.local:8787', flushMs: 60_000, fetch: fetcher, storage: { get: async (k) => store.get(k) ?? null, set: async (k, v) => void store.set(k, v), remove: async (k) => void store.delete(k) }, ...extra })
  await a.whenReady()
  const events = async () => (await a.flush(), batches.flatMap((b) => b.events))
  return { a, events, batches }
}
const kinds = (ev: { type: string; name?: string }[]) => ev.map((e) => e.type + (e.name ? ':' + e.name : ''))

type F = { type: unknown; tag: number; memoizedProps: Record<string, unknown> | string | null; return: F | null; child: F | null; sibling: F | null; index: number; stateNode: unknown }

// A fiber node: host components have a string type (tag 5), text is tag 6, everything else is a composite (tag 0).
const fib = (type: unknown, props: Record<string, unknown> | string = {}, kids: F[] = []): F => {
  const f: F = { type, tag: typeof props === 'string' ? 6 : typeof type === 'string' ? 5 : 0, memoizedProps: props, return: null, child: kids[0] ?? null, sibling: null, index: 0, stateNode: null }
  kids.forEach((k, i) => Object.assign(k, { return: f, index: i, sibling: kids[i + 1] ?? null }))
  return f
}
const text = (s: string) => fib('RCTText', { children: s }, [fib(null, s)])
const named = (name: string) => Object.assign(function () {}, { displayName: name })
const context = (name: string) => ({ $$typeof: Symbol.for('react.context'), displayName: name })

// The provider stack an Expo Router app has above every screen (recipe.json "providers"), then a screen with text.
function app(screen: F): F {
  return fib(context('LinkingContext'), { value: {} }, [fib(named('GestureHandlerRootView'), { style: { flex: 1 } }, [fib('RCTView', { style: { flex: 1 } }, [fib(named('HomeScreen'), {}, [screen])])])])
}

test('bug 1: a GestureHandlerRootView / LinkingContext ancestor is not a press handler (dead tap, no screen text)', () => {
  const target = fib('RCTView', { style: { height: 200 } })
  app(fib('RCTView', {}, [text('Welcome back, Anna'), text('Your streak: 12 days'), target]))
  const d = describeTarget(target as never)
  assert.equal(d.dead, true, 'a tap on a plain view is dead')
  assert.equal(d.label, undefined, 'no label pulled from the screen text')
  assert.equal(d.el, 'View')
})

test('bug 1: each provider alone also counts as nothing', () => {
  for (const top of [named('GestureHandlerRootView'), context('LinkingContext')]) {
    const target = fib('RCTView')
    fib(top, {}, [fib('RCTView', {}, [fib(named('HomeScreen'), {}, [fib('RCTView', {}, [text('Welcome back, Anna'), target])])])])
    const d = describeTarget(target as never)
    assert.deepEqual([d.dead, d.label, d.el], [true, undefined, 'View'])
  }
})

test('bug 1: a scroll view is not a press handler, though its host carries responder props', () => {
  const target = fib('RCTView')
  app(fib(named('ScrollView'), {}, [fib('RCTScrollView', { onResponderRelease() {}, onResponderGrant() {}, onScroll() {} }, [fib('RCTScrollContentView', {}, [text('Long article body text'), target])])]))
  const d = describeTarget(target as never)
  assert.equal(d.dead, true)
  assert.equal(d.label, undefined)
})

test('real handlers still count, with the same ids as before the fix and no doubled label text', () => {
  const lbl = text('Start trial')
  const host = fib('RCTView', { onResponderRelease() {}, onClick() {}, accessible: true }, [lbl])
  app(fib('RCTView', {}, [text('x'), fib(named('PlanCard'), {}, [fib(named('Pressable'), { onPress() {} }, [host])])]))
  const d = describeTarget(lbl.child as never, 'visible')
  assert.deepEqual([d.dead, d.el, d.label], [false, 'HomeScreen>PlanCard', 'Start trial'])
  const wrapped = (inner: F) => fib('RCTView', {}, [fib(named('HomeScreen'), {}, [fib('RCTView', {}, [text('x'), fib(named('PlanCard'), {}, [fib(named('Pressable'), { onPress() {} }, [inner])])])])])
  const lbl2 = text('Start trial')
  wrapped(fib('RCTView', { onResponderRelease() {}, onClick() {}, accessible: true }, [lbl2]))
  assert.equal(describeTarget(lbl2.child as never).id, 'hj1l28i', 'hash id pinned from the pre-fix code')

  const btn = fib('RNGestureHandlerButton', {}, [text('Next')])
  app(fib(named('RectButtonWrapper'), {}, [btn]))
  assert.equal(describeTarget(btn.child as never).dead, false, 'a native gesture-handler button host')

  const tapped = fib('RCTView')
  app(fib(named('GestureDetector'), { gesture: { type: 'tap' } }, [fib('RCTView', {}, [tapped])]))
  assert.equal(describeTarget(tapped as never).dead, false, 'a GestureDetector with a gesture')

  const sw = fib('RCTSwitch', { onChange() {} })
  app(fib('RCTView', {}, [sw]))
  assert.equal(describeTarget(sw as never).dead, false)
})

test('a dead tap keeps only its own ids, and text only when it hit text', () => {
  const t = text('Learn more')
  app(fib('RCTView', { testID: 'home-screen', accessibilityLabel: 'Home' }, [fib(named('Image'), { testID: 'hero' }, [fib('RCTImageView', { testID: 'hero' })]), t]))
  const onText = describeTarget(t as never, 'visible')
  assert.deepEqual([onText.dead, onText.label, onText.el], [true, 'Learn more', 'View'])
  assert.notEqual(onText.id, 'home-screen', 'the screen container testID is not the dead tap id')
  const img = (t.return as F).child!.child!
  const onImg = describeTarget(img as never, 'visible')
  assert.deepEqual([onImg.dead, onImg.id, onImg.el, onImg.label], [true, 'hero', 'View#hero', undefined])
})

test('bug 2: iOS inactive (the App Store purchase sheet) does not split the paywall visit; background does', async () => {
  const { events } = await boot()
  ShotikAnalytics.screen('paywall')
  AppState.emit('inactive')
  AppState.emit('active')
  assert.deepEqual(kinds(await events()), ['session', 'open', 'screen:paywall'])
  AppState.emit('inactive')
  AppState.emit('background')
  AppState.emit('inactive')
  AppState.emit('active')
  assert.deepEqual(kinds(await events()).slice(3), ['leave:paywall', 'close', 'open', 'screen:paywall'])
  ShotikAnalytics.stop()
})

test('bug 13: RevenueCat trial comes from the purchase result, not from the product having an intro offer', async () => {
  const { events } = await boot()
  const ent = (productIdentifier: string, periodType: string) => ({ customerInfo: { entitlements: { active: { pro: { productIdentifier, periodType, isActive: true } } } } })
  const P: Record<string, (...a: unknown[]) => Promise<unknown>> = {
    purchasePackage: async () => ({ productIdentifier: 'pro.monthly', ...ent('pro.monthly', 'TRIAL') }),
    purchaseStoreProduct: async () => ({ productIdentifier: 'pro.yearly', ...ent('pro.yearly', 'NORMAL') }),
    purchaseSubscriptionOption: async () => ({ productIdentifier: 'pro.weekly:base', ...ent('pro.weekly', 'TRIAL') }),
    purchaseProduct: async () => ({ productIdentifier: 'pro.life', ...ent('pro.monthly', 'TRIAL') })
  }
  ShotikAnalytics.trackRevenueCat(P)
  await P.purchasePackage({ product: { identifier: 'pro.monthly', price: 9.99, currencyCode: 'USD', introPrice: { price: 0 } } })
  await P.purchaseStoreProduct({ identifier: 'pro.yearly', price: 59.99, currencyCode: 'USD', introPrice: { price: 0 } })
  await P.purchaseSubscriptionOption({ product: { identifier: 'pro.weekly:base' } })
  await P.purchaseProduct('pro.life')
  const done = (await events()).filter((e) => e.type === 'purchase').map((e) => [e.props?.product, e.props?.status, e.props?.trial])
  assert.deepEqual(done, [
    ['pro.monthly', 'start', undefined], ['pro.monthly', 'shown', undefined], ['pro.monthly', 'done', 1],
    ['pro.yearly', 'start', undefined], ['pro.yearly', 'shown', undefined], ['pro.yearly', 'done', undefined],
    ['pro.weekly:base', 'start', undefined], ['pro.weekly:base', 'shown', undefined], ['pro.weekly:base', 'done', 1],
    ['pro.life', 'start', undefined], ['pro.life', 'shown', undefined], ['pro.life', 'done', undefined]
  ])
  ShotikAnalytics.stop()
})

test('step 3: the device context carries the release (ota, ch, rt), sdk, tzo and dev', async () => {
  const { events, batches } = await boot()
  await events()
  const c0 = batches[0].device!
  assert.equal(c0.sdk, 'rn/' + SDK_VERSION)
  assert.equal(c0.tzo, -new Date().getTimezoneOffset() || 0)
  assert.deepEqual([c0.ota, c0.ch, c0.rt, c0.dev], [undefined, undefined, undefined, undefined], 'no expo-updates, release build')
  const updates = { updateId: '0193d1c2-5b7e-7c1a-9f3e-2a4b6c8d0e1f', channel: 'production', runtimeVersion: '1.4.0', isEmbeddedLaunch: false }
  g.require = (m: string) => {
    if (m === 'expo-updates') return updates
    throw new Error('not installed')
  }
  g.__DEV__ = true
  try {
    ShotikAnalytics.track('a')
    await events()
    assert.deepEqual(batches.at(-1)!.device, { ...c0, ota: updates.updateId, ch: 'production', rt: '1.4.0', dev: 1 })
    updates.isEmbeddedLaunch = true
    ShotikAnalytics.track('b')
    await events()
    const c2 = batches.at(-1)!.device!
    assert.deepEqual([c2.ota, c2.ch, c2.rt], [undefined, 'production', '1.4.0'], 'the embedded bundle has no OTA id')
  } finally {
    delete g.require
    delete g.__DEV__
  }
  ShotikAnalytics.stop()
})

// A fetch whose status comes from the URL, built (like React Native's) on XMLHttpRequest, plus that XMLHttpRequest.
class FakeXhr {
  status = 0
  private on: Record<string, (() => void)[]> = {}
  private url = ''
  open(_m: string, url: string) {
    this.url = url
  }
  send() {
    setTimeout(() => {
      const code = /\/(\d{3})(\/|\?|$)/.exec(this.url)?.[1]
      this.status = code ? Number(code) : 0
      for (const f of this.on.loadend ?? []) f()
    }, 0)
  }
  addEventListener(e: string, f: () => void) {
    ;(this.on[e] ??= []).push(f)
  }
}
const xhrFetch = ((input: string) =>
  new Promise((resolve, reject) => {
    const x = new (g.XMLHttpRequest as typeof FakeXhr)()
    x.open('GET', input)
    x.addEventListener('loadend', () => (x.status ? resolve(new Response(null, { status: x.status })) : reject(new TypeError('Network request failed'))))
    x.send()
  })) as unknown as typeof fetch

test('step 9: fetch and XMLHttpRequest are wrapped once; failures and slow calls become net events; Shotik calls are skipped', async () => {
  const prev = { fetch: g.fetch, XMLHttpRequest: g.XMLHttpRequest }
  g.XMLHttpRequest = FakeXhr
  g.fetch = xhrFetch
  try {
    const { events } = await boot()
    const wrapped = g.fetch
    assert.notEqual(wrapped, xhrFetch)
    ShotikAnalytics.init({ appKey: 'spk_x', serverUrl: 'http://other' })
    assert.equal(g.fetch, wrapped, 'init twice wraps once')
    ShotikAnalytics.screen('feed')
    await fetch('https://api.example.com/v1/feed/200?page=2')
    await fetch('https://api.example.com/v1/users/12345/500/x?token=secret')
    await fetch('https://api.example.com/v1/down').catch(() => {})
    await fetch('http://shotik.local:8787/analytics/v1/events/500').catch(() => {})
    const x = new FakeXhr() as unknown as XMLHttpRequest
    x.open('POST', 'https://upload.example.com/files/404')
    x.send()
    await new Promise((r) => setTimeout(r, 5))
    const net = (await events()).filter((e) => e.type === 'net').map((e) => e.props)
    assert.deepEqual(net.map((p) => [p?.m, p?.host, p?.path, p?.s]), [
      ['GET', 'api.example.com', '/v1/users/:id/:id/x', 500],
      ['GET', 'api.example.com', '/v1/down', 0],
      ['POST', 'upload.example.com', '/files/:id', 404]
    ])
    assert.ok(!JSON.stringify(net).includes('secret'))
    ShotikAnalytics.stop()
    assert.equal(g.fetch, xhrFetch, 'stop restores fetch')
    assert.equal((g.XMLHttpRequest as typeof FakeXhr).prototype.open, FakeXhr.prototype.open, 'and XMLHttpRequest')
  } finally {
    Object.assign(g, prev)
  }
})

test('step 9: a tap followed by a request gets resp, and the wrapper costs <= 0.05 ms per request', async () => {
  const prev = g.fetch
  const ok = new Response(null, { status: 200 })
  const raw = (() => Promise.resolve(ok)) as unknown as typeof fetch
  g.fetch = raw
  try {
    const { a, events } = await boot()
    ShotikAnalytics.screen('cart')
    a.tap({ el: 'Plus', id: 'plus', x: 1, y: 1, nx: 1, ny: 1 })
    await fetch('https://api.example.com/cart/200')
    ShotikAnalytics.screen('done')
    const tp = (await events()).filter((e) => e.type === 'tap')
    assert.equal(typeof tp[0].props?.resp, 'number')
    const wrapped = g.fetch as typeof fetch
    const run = async (f: typeof fetch, n: number) => {
      const t0 = performance.now()
      for (let i = 0; i < n; i++) await f('https://api.example.com/items/200')
      return (performance.now() - t0) / n
    }
    await run(wrapped, 2000)
    let w = Infinity
    let r = Infinity
    for (let i = 0; i < 5; i++) (w = Math.min(w, await run(wrapped, 5000))), (r = Math.min(r, await run(raw, 5000)))
    const best = w - r
    assert.ok(best <= 0.05, 'wrapper overhead ' + (best * 1000).toFixed(2) + ' µs per request')
    console.log('wrapper overhead ' + (best * 1000).toFixed(2) + ' µs per request')
    ShotikAnalytics.stop()
  } finally {
    g.fetch = prev
  }
})

// Step 11: privacy

const pressable = (props: Record<string, unknown> = {}, label = 'Start trial 3 days') => {
  const lbl = text(label)
  app(fib('RCTView', {}, [fib('RCTView', { onClick() {}, ...props }, [lbl])]))
  return lbl.child as never
}

test('step 11: labels default to a11y (accessibility label or testID words, never visible text); visible and none modes', () => {
  assert.equal(describeTarget(pressable()).label, undefined)
  assert.equal(describeTarget(pressable({ accessibilityLabel: 'Start trial for anna@x.io' })).label, 'Start trial for [email]')
  assert.equal(describeTarget(pressable({ testID: 'startTrialButton' })).label, 'Start trial button')
  assert.match(describeTarget(pressable({ testID: 'start-trial' })).el, />HomeScreen#start-trial$/)
  const img = fib('RCTImageView', { testID: 'hero' })
  app(fib('RCTView', {}, [img]))
  assert.deepEqual([describeTarget(img as never).dead, describeTarget(img as never).label], [true, 'Hero'], 'a dead tap gets its own testID words, never screen text')
  assert.equal(describeTarget(pressable(), 'visible').label, 'Start trial # days')
  assert.equal(describeTarget(pressable({}, 'Order 123456 for +1 (555) 123-4567'), 'visible').label, 'Order [n] for [phone]')
  assert.equal(describeTarget(pressable({ accessibilityLabel: 'Go', testID: 'go' }), 'none').label, undefined)
})

test('step 11: init({ labels }) sets the mode and stop() restores the a11y default', async () => {
  await boot({ labels: 'visible' })
  assert.equal(describeTarget(pressable()).label, 'Start trial # days')
  ShotikAnalytics.stop()
  assert.equal(describeTarget(pressable()).label, undefined)
})

test('step 11: a tap inside ShotikMask or a secure input is masked: no label and no position on the wire', async () => {
  const inMask = fib('RCTView')
  app(fib(ShotikMask, {}, [fib('RCTView', { nativeID: 'shotik-mask', onClick() {}, accessibilityLabel: 'Card 4242' }, [inMask])]))
  const m = describeTarget(inMask as never)
  assert.deepEqual([m.masked, m.secure, m.label], [true, false, undefined])
  const pw = fib('RCTSinglelineTextInputView', { secureTextEntry: true, testID: 'pw', onClick() {} })
  app(fib(named('TextInput'), { secureTextEntry: true }, [pw]))
  const s = describeTarget(pw as never)
  assert.deepEqual([s.input, s.secure, s.masked, s.label, s.el, s.id], [true, true, true, undefined, 'TextInput#pw', 'pw'])
  const { events } = await boot()
  ShotikAnalytics.screen('pay')
  const root = new ShotikAnalyticsRoot({}) as unknown as Record<string, (e: unknown) => void> & { componentWillUnmount(): void }
  const touch = (x: number, y: number, t: F) => ({ nativeEvent: { pageX: x, pageY: y, touches: [{}] }, _targetInst: t })
  for (const t of [inMask, pw, fib('RCTView')]) (root.onStart(touch(120, 300, t)), root.onEnd(touch(121, 301, t)))
  ShotikAnalytics.stop()
  root.componentWillUnmount()
  const tp = (await events()).filter((e) => e.type === 'tap').map((e) => e.props!)
  assert.deepEqual(tp.map((p) => ['x', 'y', 'nx', 'ny'].filter((k) => k in p)), [[], [], ['x', 'y', 'nx', 'ny']])
  assert.ok(!JSON.stringify(tp).includes('4242'))
})

// Step 12: UI-state fingerprints

type R = { x: number; y: number; width: number; height: number }
const at = (f: F, x: number, y = 100, w = 80, h = 40) => Object.assign(f, { stateNode: { getBoundingClientRect: (): R => ({ x, y, width: w, height: h }) } })
const btn = (id: string | null, x = 10, extra: Record<string, unknown> = {}) => at(fib('RCTView', { onClick() {}, ...(id ? { testID: id } : {}), ...extra }), x)
const screenOf = (name: string, kids: F[]) => fib(named(name), { route: { key: name + '-k' }, navigation: {} }, [fib('RCTView', {}, kids)])
const rootOf = (kids: F[]) => fib(ShotikAnalyticsRoot, {}, [fib('RCTView', { style: { flex: 1 } }, kids)])
const fp = (r: F) => uiFingerprint(r as never, 400, 800)

test('step 12: the fingerprint is the set of visible interactive ids: order-free, 8 hex, count, ids from testID or structure', () => {
  const a = fp(rootOf([screenOf('Plan', [btn('monthly'), btn('yearly'), fib('RCTView', {}, [text('Pick a plan')]), btn(null)])]))!
  const b = fp(rootOf([screenOf('Plan', [btn('yearly'), btn('monthly'), fib('RCTView', {}, [text('Pick a plan')]), btn(null)])]))
  assert.match(a.h, /^[0-9a-f]{8}$/)
  assert.equal(a.n, 3)
  assert.deepEqual(a, b, 'testID sets are order-free')
  assert.notEqual(fp(rootOf([screenOf('Plan', [btn(null), btn('yearly'), btn('monthly'), fib('RCTView', {}, [text('Pick a plan')])])]))!.h, a.h, 'an untagged button that moved is another element')
  assert.notEqual(fp(rootOf([screenOf('Plan', [btn('monthly'), btn('yearly'), fib('RCTView', {}, [text('Pick a plan')]), btn('continue')])]))!.h, a.h)
  assert.deepEqual(fp(rootOf([screenOf('Plan', [btn('monthly'), btn('monthly'), fib('RCTView', {}, [text('x')])])])), fp(rootOf([screenOf('Plan', [btn('monthly')])])), 'duplicates count once')
})

test('step 12: only what is on screen counts: offscreen pager pages, hidden screens, display none, Offscreen trees, invisible cells', () => {
  const base = fp(rootOf([screenOf('Onb', [btn('next')])]))!
  const pager = (x0: number) => fib('RCTScrollView', { horizontal: true }, [0, 1, 2].map((i) => fib('RCTView', {}, [btn('step' + i, x0 + i * 400)])))
  const p0 = fp(rootOf([screenOf('Onb', [pager(0), btn('next')])]))!
  const p1 = fp(rootOf([screenOf('Onb', [pager(-400), btn('next')])]))!
  assert.deepEqual([p0.n, p1.n], [2, 2])
  assert.notEqual(p0.h, p1.h, 'paging moves the visible set')
  const hiddenTrees = [
    fib('RNSScreen', { activityState: 0 }, [btn('behind')]),
    fib('RCTView', { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' }, [btn('card-behind')]),
    fib('RCTView', { style: [{ flex: 1 }, { display: 'none' }] }, [btn('other-tab')]),
    Object.assign(fib(null, {}, [btn('frozen')]), { tag: 22, memoizedState: {} }),
    btn('gone', 900),
    btn('zero', 10, {}),
    fib(named('CellRenderer'), { cellKey: 'row-9', item: {} }, [at(fib('RCTView', {}, [btn('row-like')]), 10, 2000)])
  ]
  Object.assign(hiddenTrees[5], { stateNode: { getBoundingClientRect: (): R => ({ x: 10, y: 10, width: 0, height: 0 }) } })
  assert.deepEqual(fp(rootOf([...hiddenTrees, screenOf('Onb', [btn('next')])])), base)
  const cells = fp(rootOf([screenOf('Feed', [fib(named('CellRenderer'), { cellKey: 'k1', item: {} }, [at(fib('RCTView', {}, [btn('like')]), 0, 100, 400, 80)])])]))!
  assert.equal(cells.n, 2, 'a visible cell adds its key and its buttons')
})

test('step 12: structural ids are relative to the nearest screen, so stack history does not change the fingerprint', () => {
  const s = () => screenOf('Paywall', [fib('RCTView', {}, [btn(null), btn(null)])])
  const direct = fp(rootOf([fib('RNSScreenStack', {}, [s()])]))
  const deep = fp(rootOf([fib('RNSScreenStack', {}, [fib('RNSScreen', { activityState: 0 }, [screenOf('Home', [btn(null)])]), fib('RNSScreen', { activityState: 0 }, [screenOf('Plan', [btn(null)])]), s()])]))
  assert.deepEqual(deep, direct)
  const noLayout = (f: F): F => (f.stateNode && (f.stateNode = null), f.child && noLayout(f.child), f.sibling && noLayout(f.sibling), f)
  assert.equal(fp(noLayout(rootOf([screenOf('Onb', [btn('a', 900), btn('b')])])))!.n, 2, 'old architecture: every mounted element counts')
})

test('step 12: fingerprint budget: <= 1 ms per walk on a 4000-fiber synthetic tree with 80 interactive hosts', () => {
  const row = (i: number) => fib(named('Row'), { i }, [fib('RCTView', {}, [...Array.from({ length: 12 }, () => fib(named('Badge'), {}, [fib('RCTView', { style: { padding: 2 } }, [text('·')])])), fib(named('Pressable'), { onPress() {} }, [btn(i % 2 ? 'row-' + i : null, 10, { accessible: true })])])])
  const tree = rootOf([fib(named('Providers'), {}, [fib(named('Nav'), {}, [screenOf('Feed', [fib('RCTScrollView', {}, Array.from({ length: 80 }, (_, i) => row(i)))])])])])
  let count = 0
  const walk = (f: F | null): void => void (f && (count++, walk(f.child), walk(f.sibling)))
  walk(tree)
  assert.ok(count >= 4000, count + ' fibers')
  const r = fp(tree)!
  assert.equal(r.n, 80)
  for (let i = 0; i < 50; i++) fp(tree)
  let best = Infinity
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now()
    for (let i = 0; i < 200; i++) fp(tree)
    best = Math.min(best, (performance.now() - t0) / 200)
  }
  console.log('fingerprint walk ' + best.toFixed(3) + ' ms over ' + count + ' fibers (V8; Hermes is slower, the walk spaces itself at 1000 x its own ms)')
  assert.ok(best <= 1, 'walk ' + best.toFixed(3) + ' ms')
})

test('step 12: the root walks its own fiber after a tap, at most once a second: baseline first, then state, and the tap gets resp', async () => {
  const { events } = await boot()
  ShotikAnalytics.screen('onboarding')
  const root = new ShotikAnalyticsRoot({}) as unknown as Record<string, (e: unknown) => void> & { componentDidMount(): void; componentWillUnmount(): void; _reactInternals?: F }
  const next = btn('step1-next')
  const host = fib('RCTView', {}, [fib('RCTView', {}, [next])])
  root._reactInternals = fib(ShotikAnalyticsRoot, {}, [host])
  const calls: unknown[][] = []
  const c = ShotikAnalytics.client!
  const orig = c.uiState.bind(c)
  c.uiState = (...a: Parameters<typeof orig>) => (calls.push(a), orig(...a))
  root.componentDidMount()
  await new Promise((r) => setTimeout(r, 750))
  assert.equal(calls.length, 1, 'the screen kick walked once (baseline)')
  const page2 = fib('RCTView', {}, [btn('step2-skip'), btn('step2-next')])
  Object.assign(page2, { return: host })
  host.child = page2
  const touch = { nativeEvent: { pageX: 50, pageY: 120, touches: [{}] }, _targetInst: next }
  root.onStart(touch)
  root.onEnd(touch)
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(calls.length, 1, 'no second walk within a second of the first')
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(calls.length, 2)
  ShotikAnalytics.stop()
  root.componentWillUnmount()
  const ev = await events()
  const st = ev.filter((e) => e.type === 'state')
  assert.equal(st.length, 1)
  assert.equal(st[0].screen, 'onboarding')
  assert.equal(st[0].props!.n, 2)
  assert.equal(typeof ev.find((e) => e.type === 'tap')!.props!.resp, 'number')
})

// Step 13: fields

test('step 13: capture-phase focus / change / blur at the root become one field event; nothing of the text leaves', async () => {
  const { events } = await boot()
  ShotikAnalytics.screen('signup')
  const root = new ShotikAnalyticsRoot({}) as unknown as Record<string, (e: unknown) => void> & { componentDidMount(): void; componentWillUnmount(): void }
  root.componentDidMount()
  const email = fib('RCTSinglelineTextInputView', { testID: 'email', text: '', onClick() {} })
  app(fib(named('TextInput'), {}, [email]))
  const pw = fib('RCTSinglelineTextInputView', { secureTextEntry: true, text: 'hunter2', onClick() {} })
  app(fib(named('TextInput'), { secureTextEntry: true }, [pw]))
  const sw = fib('RCTSwitch', { onChange() {} })
  app(fib('RCTView', {}, [sw]))
  const tE = { tag: 11 }
  const tP = { tag: 12 }
  const ev = (target: unknown, inst: F, text?: string) => ({ target, _targetInst: inst, nativeEvent: text === undefined ? {} : { text } })
  root.onFocus(ev({ tag: 13 }, fib('RCTView', { focusable: true })))
  root.onFocus(ev(tE, email))
  for (const s of ['a', 'an', 'anna@x.io']) root.onChange(ev(tE, email, s))
  root.onChange(ev({ tag: 14 }, sw))
  await new Promise((r) => setTimeout(r, 30))
  root.onBlur(ev(tE, email))
  root.onBlur(ev(tE, email))
  root.onFocus(ev(tP, pw))
  root.onChange(ev(tP, pw, 'hunter22'))
  AppState.emit('background')
  ShotikAnalytics.stop()
  root.componentWillUnmount()
  const all = await events()
  const f = all.filter((e) => e.type === 'field')
  assert.equal(f.length, 2)
  assert.deepEqual([f[0].screen, f[0].props!.id, f[0].props!.el, f[0].props!.edits, f[0].props!.filled], ['signup', 'email', 'TextInput#email', 3, 1])
  assert.ok((f[0].props!.ms as number) >= 25)
  assert.deepEqual(Object.keys(f[1].props!), ['id', 'el', 'ms', 'filled'], 'a secure input has no edits')
  assert.ok(f[0].ts < all.find((e) => e.type === 'close')!.ts + 1)
  assert.ok(!/anna|hunter/.test(JSON.stringify(all)))
})

// Step 12: RevenueCat store truth

test('step 12: RevenueCat customerInfo listener: conversions, renewals and paywall-UI purchases once each; a wrapped purchase is not doubled; restores only move the watermark', async () => {
  const { events } = await boot()
  const now = Date.now()
  const day = 86_400_000
  let listener: ((i: unknown) => void) | undefined
  let adds = 0
  const info = (productIdentifier: string, latest: number, periodType = 'NORMAL', first = latest) => ({ entitlements: { active: { pro: { productIdentifier, isActive: true, periodType, latestPurchaseDateMillis: latest, originalPurchaseDateMillis: first } } } })
  const P: Record<string, unknown> = {
    addCustomerInfoUpdateListener: (l: (i: unknown) => void) => void ((listener = l), adds++),
    removeCustomerInfoUpdateListener: (l: unknown) => void (listener === l && (listener = undefined)),
    purchasePackage: async () => (listener!(info('pro.monthly', now + 10, 'TRIAL')), { productIdentifier: 'pro.monthly', customerInfo: info('pro.monthly', now + 10, 'TRIAL') }),
    restorePurchases: async () => {
      const i = info('pro.yearly', now + 20, 'NORMAL', now - 400 * day)
      listener!(i)
      return i
    }
  }
  ShotikAnalytics.trackRevenueCat(P)
  ShotikAnalytics.trackRevenueCat(P)
  assert.equal(adds, 1, 'one listener')
  await (P.purchasePackage as (a: unknown) => Promise<unknown>)({ product: { identifier: 'pro.monthly', price: 9.99, currencyCode: 'USD' } })
  listener!(info('pro.monthly', now + 10, 'TRIAL'))
  listener!(info('pro.monthly', now + 30 * day, 'NORMAL', now + 10))
  listener!(info('pro.monthly', now + 30 * day, 'NORMAL', now + 10))
  await (P.restorePurchases as () => Promise<unknown>)()
  listener!(info('pro.yearly', now + 20, 'NORMAL', now - 400 * day))
  listener!({ entitlements: { active: { ui: { productIdentifier: 'pro.weekly:base', isActive: true, periodType: 'NORMAL', latestPurchaseDate: new Date(now + 40).toISOString(), originalPurchaseDate: new Date(now + 40).toISOString() } } } })
  const rows = (await events()).filter((e) => e.type === 'purchase').map((e) => { const p = e.props!; return [p.product, p.status, p.price, p.trial, p.renew, p.conv, p.at] })
  assert.deepEqual(rows, [
    ['pro.monthly', 'start', 9.99, undefined, undefined, undefined, undefined],
    ['pro.monthly', 'shown', 9.99, undefined, undefined, undefined, undefined],
    ['pro.monthly', 'done', 9.99, 1, undefined, undefined, now + 10],
    ['pro.monthly', 'done', undefined, undefined, 1, 1, now + 30 * day],
    ['pro.weekly', 'done', undefined, undefined, undefined, undefined, now + 40]
  ])
  ShotikAnalytics.stop()
  assert.equal(listener, undefined, 'stop removes the listener')
})

test('sheet(): outcomes map to purchase statuses with ps, currency, code and sf', async () => {
  const { events } = await boot()
  const outcomes = ['shown', 'confirmed', 'cancelled', 'failed', 'pending', 'not_shown'] as const
  for (const outcome of outcomes) ShotikAnalytics.sheet({ product: 'pro.monthly', outcome, priceString: '$9.99', currency: 'USD', code: outcome === 'failed' ? 'E1' : undefined, storefront: 'USA' })
  const rows = (await events()).filter((e) => e.type === 'purchase').map((e) => [e.props?.status, e.props?.ps, e.props?.currency, e.props?.code, e.props?.sf])
  assert.deepEqual(rows, [
    ['shown', '$9.99', 'USD', undefined, 'USA'], ['done', '$9.99', 'USD', undefined, 'USA'], ['cancel', '$9.99', 'USD', undefined, 'USA'],
    ['fail', '$9.99', 'USD', 'E1', 'USA'], ['pending', '$9.99', 'USD', undefined, 'USA'], ['not_shown', '$9.99', 'USD', undefined, 'USA']
  ])
  ShotikAnalytics.stop()
})

test('RevenueCat wrapper: shown, then cancelled / pending / failed(code) with priceString and storefront', async () => {
  const { events } = await boot()
  const errs: Record<string, unknown>[] = [{ userCancelled: true }, { readableErrorCode: 'PAYMENT_PENDING_ERROR' }, { readableErrorCode: 'PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR' }]
  const P: Record<string, unknown> = {
    getStorefront: async () => ({ countryCode: 'DE' }),
    purchasePackage: async () => {
      throw errs.shift()
    }
  }
  ShotikAnalytics.trackRevenueCat(P)
  for (let i = 0; i < 3; i++) await (P.purchasePackage as (a: unknown) => Promise<unknown>)({ product: { identifier: 'pro.monthly', price: 9.99, currencyCode: 'EUR', priceString: '9,99 €' } }).catch(() => {})
  const rows = (await events()).filter((e) => e.type === 'purchase').map((e) => [e.props?.status, e.props?.ps, e.props?.sf, e.props?.code])
  assert.deepEqual(rows, [
    ['start', '9,99 €', 'DE', undefined], ['shown', '9,99 €', 'DE', undefined], ['cancel', '9,99 €', 'DE', undefined],
    ['start', '9,99 €', 'DE', undefined], ['shown', '9,99 €', 'DE', undefined], ['pending', '9,99 €', 'DE', undefined],
    ['start', '9,99 €', 'DE', undefined], ['shown', '9,99 €', 'DE', undefined], ['fail', '9,99 €', 'DE', 'PRODUCT_NOT_AVAILABLE_FOR_PURCHASE_ERROR']
  ])
  ShotikAnalytics.stop()
})
