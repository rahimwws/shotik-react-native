// Shotik analytics core: sessions, screens and time on screen, taps with rage detection, scroll depth, stalls, the
// offline queue and batched upload. Platform-free (no React Native imports), so it runs and is tested under plain Node.

import { releaseBuild, retryAfterMs, serverBase } from '../client'
import { cleanProps, healthLabel, healthPattern, redact } from './privacy'
import { Replay } from './replay'
import type { ReplayWalk } from './replay'
import { pack } from './wire'
import type { DeviceContext, EventType, ReplayChunk, ReplayWhy, WireEvent, Wireframe } from './wire'

export interface Storage {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

export type Consent = 'granted' | 'denied' | 'pending'

export interface AnalyticsConfig {
  appKey: string
  // The ingest origin; DEFAULT_SERVER (src/client.ts) when absent. Release builds send nothing over plain http to a public host.
  serverUrl?: string
  storage?: Storage
  device?: () => DeviceContext
  // pending: events are kept on the device and sent only after setConsent('granted'). Default granted.
  consent?: Consent
  // Share of sessions that record wireframes (0..1). Default 0.2.
  snapshots?: number
  // Tap labels: 'a11y' (default) the accessibility label or a testID-derived name only, 'visible' also the visible text, 'none' no labels.
  labels?: 'a11y' | 'visible' | 'none'
  // Extra health terms for the label filter (privacy.ts HEALTH_TERMS rules: a trailing * is a prefix). The filter itself is always on.
  healthTerms?: string[]
  // Wireframe replay (PROTOCOL.md 4.7): on by default; false turns it off, wifiOnly holds uploads off Wi-Fi (wifi() answers).
  replay?: false | { wifiOnly?: boolean }
  wifi?: () => Promise<boolean>
  flushMs?: number
  sessionTimeoutMs?: number
  debug?: boolean
  fetch?: typeof fetch
  now?: () => number
  // Every recorded event, as it is queued (the support widget's friction chip listens here, PROTOCOL.md §3.12).
  onEvent?: (type: EventType, name: string | undefined, screen: string | undefined, props: Record<string, unknown> | undefined) => void
}

// masked: inside <ShotikMask> or a secure text input; x/y still feed rage detection but never leave the device.
type TapInput = { el: string; id?: string; label?: string; x: number; y: number; nx: number; ny: number; dead?: boolean; input?: boolean; masked?: boolean; ts?: number }

// An active store entitlement (RevenueCat customerInfo): product, its latest purchase and first purchase (ms), trial period.
export type Entitled = { product: string; at: number; first?: number; trial?: boolean }

// The newest tap waits for a response (a screen change or a request start) for up to RESP_MS, or until the next tap.
interface Held {
  t: TapInput
  ts: number
  screen?: string
  resp?: number
  moved?: boolean
  checked?: boolean
  burst?: Held[]
}

interface Pending {
  x: number
  y: number
  t: number
  h: Held
}

export type SheetOutcome = 'shown' | 'confirmed' | 'cancelled' | 'failed' | 'pending' | 'not_shown'
export const SHEET_STATUS: Record<SheetOutcome, 'shown' | 'done' | 'cancel' | 'fail' | 'pending' | 'not_shown'> = { shown: 'shown', confirmed: 'done', cancelled: 'cancel', failed: 'fail', pending: 'pending', not_shown: 'not_shown' }

const K = { anon: 'shotik.support.anon', state: 'shotik.analytics.state', queue: 'shotik.analytics.queue', consent: 'shotik.analytics.consent', purchases: 'shotik.analytics.purchases', replay: 'shotik.analytics.replay' }
const MAX_QUEUE = 2000
const BATCH = 300
const RAGE_N = 3
const RAGE_MS = 800
const RAGE_PT = 40
const RESP_MS = 1500
const NET_SLOW_MS = 3000
const ERRTAP_MS = 2000
const REPLAY_REQS = 8

export type Gesture = { k: 'long' | 'swipe' | 'pan' | 'pinch'; dir?: 'left' | 'right' | 'up' | 'down' | 'in' | 'out'; dx: number; dy: number; ms: number; el: string; id: string; sc?: number; ts?: number }
export type Scrolled = { el: string; id: string; off: number; len: number; vis: number; hz?: boolean; pg?: number; ts: number; screen?: string }

// The SDK's own cost this session (perf on close): the last 256 samples per path, bytes uploaded.
const costs = () => ({ tap: [] as number[], walk: [] as number[], fp: [] as number[], rb: 0, eb: 0 })
const p95 = (a: number[]) => {
  if (!a.length) return undefined
  const s = a.slice().sort((x, y) => x - y)
  return Math.round(s[Math.ceil(s.length * 0.95) - 1] * 1000) / 1000
}

// Sent as `sdk: 'rn/<version>'` in the device context. Keep equal to package.json (a unit test checks it).
export const SDK_VERSION = '0.3.1'

// A request URL as host + path template: no scheme, credentials, query or fragment; ids, UUIDs, hex, digit runs, tokens
// of 8+ characters with 2+ digits, emails, anything redact() changes and percent-encoded or non-ASCII segments become :id
// (a file extension stays). A plain-word segment (a username) can't be detected and stays. Plain string work, because React Native's URL polyfill lacks host/pathname.
export function netTarget(url: string): { host: string; path: string } {
  const m = /^(?:[a-z][a-z0-9+.-]*:)?\/\/([^/?#]*)([^?#]*)/i.exec(url)
  const host = (m ? m[1] : '').replace(/^.*@/, '').toLowerCase()
  const raw = m ? m[2] : url.replace(/[?#].*$/, '')
  const id = (s: string) => (/\d/.test(s) && (/^[\d.,_-]+$/.test(s) || /^[0-9a-f-]{16,}$/i.test(s))) || (s.length >= 8 && /^[\w-]+$/.test(s) && /\d.*\d/.test(s)) || /@|%[0-9a-f]{2}|[^\x00-\x7f]/i.test(s) || redact(s) !== s
  const seg = (s: string) => {
    const x = /^(.+)(\.[a-z0-9]{1,5})$/i.exec(s)
    return x && id(x[1]) && !/@|%40/.test(s) ? ':id' + x[2] : id(s) ? ':id' : s
  }
  const path = raw.split('/').map(seg).join('/').slice(0, 120)
  return { host, path: path || '/' }
}

const rnd = () => Math.random().toString(36).slice(2, 10)
const uid = () => Date.now().toString(36) + rnd() + rnd()

export class Analytics {
  readonly cfg: AnalyticsConfig
  private st: Storage | null
  private now: () => number
  private queue: WireEvent[] = []
  private snaps: Wireframe[] = []
  private anon = ''
  private userId: string | null = null
  private firstSeen = 0
  private sessionId = ''
  private lastActive = 0
  private seq = 0
  private sampled = false
  private consent: Consent
  private screen: string | undefined
  private screenAt = 0
  private screenStats = { depth: 0, drag: 0, stalls: 0, maxStall: 0 }
  private taps: Pending[] = []
  private held: Held | null = null
  private waiting: Held[] = []
  private states = false
  private stateH: string | undefined
  private marks: Record<string, { t: number; tr?: 1 }> = {}
  private snapped = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private sending = false
  private inflight: Promise<void> | null = null
  private backoff = 0
  private retryAt = 0
  private batch = BATCH
  private base: string | null
  private health: RegExp
  private ready: Promise<void>
  private active = true
  private loaded = false
  private fresh = true
  private storeIssue: 'none' | 'error' | undefined
  private replay = new Replay()
  private cost = costs()
  private lastTap: { ts: number; screen?: string } = { ts: -Infinity }

  constructor(cfg: AnalyticsConfig) {
    this.cfg = cfg
    this.st = cfg.storage ?? null
    this.now = cfg.now ?? Date.now
    this.consent = cfg.consent ?? 'granted'
    this.base = serverBase(cfg.serverUrl, !releaseBuild(cfg.debug))
    this.health = healthPattern(cfg.healthTerms)
    this.ready = this.load()
  }

  private async load(): Promise<void> {
    const st = this.st
    if (st) {
      try {
        const [anon, raw, q, c, pm, rp] = await Promise.all([st.get(K.anon), st.get(K.state), st.get(K.queue), st.get(K.consent), st.get(K.purchases), st.get(K.replay)])
        this.anon = anon ?? ''
        const s = raw ? JSON.parse(raw) : null
        if (s) {
          this.fresh = false
          this.firstSeen = s.f ?? 0
          this.sessionId = s.s ?? ''
          this.lastActive = s.l ?? 0
          this.seq = s.q ?? 0
          this.sampled = !!s.p
          this.userId = this.userId ?? s.u ?? null
        }
        if (q) this.queue = (JSON.parse(q) as WireEvent[]).concat(this.queue).slice(-MAX_QUEUE)
        if (c === 'granted' || c === 'denied') this.consent = c
        if (pm) this.marks = JSON.parse(pm) ?? {}
        if (rp) {
          const r = JSON.parse(rp) as { why?: ReplayWhy; chunks?: ReplayChunk[] }
          if (Array.isArray(r?.chunks)) this.replay.restore(r.why ?? 'crash', r.chunks)
          st.remove(K.replay).catch(() => {})
        }
      } catch {
        this.storeIssue = 'error'
      }
    } else this.storeIssue = 'none'
    if (!this.anon) {
      this.anon = 'anon_' + uid()
      st?.set(K.anon, this.anon).catch(() => {})
    }
    if (!this.firstSeen) this.firstSeen = this.now()
    this.loaded = true
    const pre = this.queue.filter((e) => !e.sessionId)
    const n = this.queue.length
    this.touch(pre[0]?.ts)
    const at = pre.length && this.queue.length > n ? this.queue.indexOf(pre[0]) : -1
    if (at >= 0) {
      const [s] = this.queue.splice(this.queue.length - 1, 1)
      this.queue.splice(at, 0, { ...s, screen: pre[0].screen })
    }
    for (const ev of pre) Object.assign(ev, { sessionId: this.sessionId, seq: ++this.seq })
    if (pre.length) this.lastActive = Math.max(this.lastActive, pre[pre.length - 1].ts)
    this.schedule()
  }

  // Starts a new session after sessionTimeoutMs (30 min) of inactivity. at: when the activity happened (events queued before storage loaded).
  private touch(at?: number): void {
    const t = at ?? this.now()
    if (!this.loaded) return
    if (!this.sessionId || t - this.lastActive > (this.cfg.sessionTimeoutMs ?? 30 * 60_000)) {
      const first = this.fresh
      this.fresh = false
      this.sessionId = 's_' + uid()
      this.seq = 0
      this.sampled = Math.random() < (this.cfg.snapshots ?? 0.2)
      this.snapped.clear()
      this.cost = costs()
      this.lastActive = t
      const props = { ...(first && { first: 1 }), ...(this.storeIssue && { store: this.storeIssue }) }
      this.push('session', undefined, Object.keys(props).length ? props : undefined, t)
    }
    this.lastActive = t
  }

  private push(type: EventType, name?: string, props?: Record<string, unknown>, ts?: number, screen = this.screen): void {
    if (this.consent === 'denied') return
    this.queue.push({ seq: ++this.seq, ts: ts ?? this.now(), type, sessionId: this.sessionId, screen, name, props })
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE)
    if (this.cfg.debug) console.log('[shotik]', type, name ?? '', this.screen ?? '', props ?? '')
    this.cfg.onEvent?.(type, name, this.screen, props)
    this.save()
    if (this.queue.length >= BATCH) this.flush()
  }

  private save(): void {
    if (!this.st || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.persist()
    }, 1000)
  }

  private persist(): void {
    const st = this.st
    if (!st) return
    st.set(K.state, JSON.stringify({ f: this.firstSeen, s: this.sessionId, l: this.lastActive, q: this.seq, p: this.sampled ? 1 : 0, u: this.userId })).catch(() => {})
    st.set(K.queue, JSON.stringify(this.queue)).catch(() => {})
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.flush().finally(() => this.active && this.schedule())
    }, Math.max((this.cfg.flushMs ?? 10_000) * Math.pow(2, this.backoff), this.retryAt - this.now()))
  }

  // The base URL uploads go to; null when nothing may be sent (no serverUrl, or plain http to a public host in a release build).
  get server(): string | null {
    return this.base
  }

  // 429 / 503 with Retry-After: nothing is uploaded again before it (capped at 1 h); without the header the backoff applies.
  private hold(r: Response): void {
    if (r.status !== 429 && r.status !== 503) return
    const ms = retryAfterMs(r.headers?.get?.('retry-after'), this.now())
    if (ms) this.retryAt = this.now() + ms
  }

  // Public API

  private get dev(): boolean {
    return !!(this.cfg.debug || (globalThis as { __DEV__?: boolean }).__DEV__)
  }

  // A connection check: one test event, sent now. It goes through the same queue, key and route as everything else, flagged
  // kind 'test', so the server shows "Test event received" and never counts it as a session, a user or a metric.
  sendTestEvent(): Promise<void> {
    if (this.consent === 'denied') return Promise.resolve()
    this.queue.push({ seq: ++this.seq, ts: this.now(), type: 'custom', sessionId: this.sessionId || 'test_' + this.anon, name: 'shotik_test', kind: 'test' })
    return this.flush()
  }

  // Personal-data keys are dropped and string values redacted on the device (privacy.ts).
  track(name: string, props?: Record<string, unknown>): void {
    this.touch()
    this.push('custom', redact(name), cleanProps(props, this.dev))
  }

  identify(userId: string | null, traits?: Record<string, unknown>): void {
    this.userId = userId
    this.push('identify', undefined, traits ? { traits: cleanProps(traits, this.dev) } : undefined)
  }

  // Screen change: closes the previous screen with its time and scroll depth.
  screenView(name: string): void {
    if (name === this.screen) return
    this.touch()
    const from = this.screen
    this.drain(true)
    this.respond(true)
    this.leave()
    this.stateH = undefined
    this.screen = name
    this.screenAt = this.now()
    this.push('screen', name, from ? { from } : undefined)
  }

  private leave(): void {
    if (!this.screen) return
    const s = this.screenStats
    const p: Record<string, unknown> = { dur: this.now() - this.screenAt }
    if (s.depth) p.depth = Math.round(s.depth * 100) / 100
    if (s.drag) p.drag = Math.round(s.drag)
    if (s.stalls) {
      p.stalls = s.stalls
      p.maxStall = s.maxStall
    }
    this.push('leave', this.screen, p)
    this.screenStats = { depth: 0, drag: 0, stalls: 0, maxStall: 0 }
  }

  get currentScreen(): string | undefined {
    return this.screen
  }

  screenReady(ms: number): void {
    if (ms > 700) this.push('slow', this.screen, { ms: Math.round(ms), kind: 'ready' })
  }

  stall(ms: number): void {
    const s = this.screenStats
    s.stalls++
    s.maxStall = Math.max(s.maxStall, Math.round(ms))
    if (ms > 1000) this.push('slow', this.screen, { ms: Math.round(ms), kind: 'stall' })
  }

  // A tap with its element identity. dead = nothing on the touched element handles presses; it stays dead unless the
  // screen changes within RESP_MS. The tap is queued once it is resolved: on its response, the next tap, or RESP_MS
  // later (checked on every flush), with its own ts and screen. resp = ms to the first screen change or request start,
  // attributed to the newest tap only; a tap that stays dead carries none (a request it can't have caused). Rage needs 3 taps within 800 ms and 40 pt, at least one of them without a resp.
  tap(t: TapInput): void {
    this.touch()
    const now = t.ts ?? this.now()
    this.release()
    const h: Held = { t, ts: now, screen: this.screen }
    this.lastTap = { ts: now, screen: this.screen }
    this.taps = this.taps.filter((q) => now - q.t < RAGE_MS && Math.hypot(q.x - t.x, q.y - t.y) < RAGE_PT)
    this.taps.push({ x: t.x, y: t.y, t: now, h })
    if (this.taps.length === RAGE_N) h.burst = this.taps.map((q) => q.h)
    this.held = h
  }

  private respond(screen: boolean): void {
    const h = this.held
    if (!h) return
    const dt = this.now() - h.ts
    if (dt > RESP_MS) return this.release()
    h.resp ??= Math.max(0, Math.round(dt))
    if (screen) {
      h.moved = true
      this.release()
    }
  }

  private settle(all: boolean): void {
    if (this.held && (all || this.now() - this.held.ts > RESP_MS)) this.release()
    this.drain(all)
  }

  // While UI-state fingerprints run (uiState was called), a resolved tap with no response waits for the next walk.
  private release(): void {
    const h = this.held
    if (!h) return
    this.held = null
    if (this.states && !h.checked && h.resp === undefined && !h.t.dead && !h.t.input) return void this.waiting.push(h)
    this.emit(h)
  }

  private drain(all: boolean): void {
    const now = this.now()
    while (this.waiting.length && (all || now - this.waiting[0].ts > RESP_MS)) this.emit(this.waiting.shift()!)
  }

  private emit(h: Held): void {
    const t = h.t
    const dead = t.dead && !h.moved
    if (dead) h.resp = undefined
    const at = t.masked ? {} : { x: Math.round(t.x), y: Math.round(t.y) }
    const p: Record<string, unknown> = { el: t.el, ...at, ...(!t.masked && { nx: t.nx, ny: t.ny }) }
    if (t.id) p.id = t.id
    const label = t.label && healthLabel(t.label, this.health)
    if (label) p.label = label
    if (dead) p.dead = 1
    if (t.input) p.input = 1
    if (h.resp !== undefined) p.resp = h.resp
    this.push('tap', undefined, p, h.ts, h.screen)
    const rage = h.burst?.some((b) => b.resp === undefined)
    if (rage) this.push('rage', undefined, { el: t.el, id: t.id, label, n: RAGE_N, ...at }, h.ts, h.screen)
    if (rage || dead || (!t.input && h.resp === undefined)) this.signal(rage ? 'rage' : dead ? 'dead' : 'unresponsive')
  }

  // A replay signal (PROTOCOL.md 4.7): an unsampled session's ring of the last 30 s is released for upload.
  private signal(why: ReplayWhy): void {
    this.replay.signal(why, this.now())
  }

  // A UI-state fingerprint walk finished (h null: none possible). The first one on a screen is its baseline; a different h
  // later on the same screen is a `state` event and the response of every tap waiting for this walk. quiet (after a
  // vertical scroll) only moves the baseline.
  uiState(h: string | null, n = 0, quiet = false): boolean {
    this.states = true
    const changed = h !== null && this.stateH !== undefined && h !== this.stateH && !quiet
    if (h !== null) this.stateH = h
    if (changed) {
      const now = this.now()
      for (const w of this.waiting) if (now - w.ts <= RESP_MS) w.resp = Math.round(now - w.ts)
      this.respond(false)
    }
    if (this.held) this.held.checked = true
    this.drain(true)
    if (changed) this.push('state', undefined, { h, n })
    return changed
  }

  // One focus span of a text input: ts = focus time, ms focused, edits (none for secure inputs), filled. Never a value or length.
  field(f: { id: string; el: string; ts: number; ms: number; edits?: number; filled?: boolean; screen?: string }): void {
    this.touch()
    this.push('field', undefined, { id: f.id, el: f.el, ms: Math.max(0, Math.round(f.ms)), edits: f.edits === undefined ? undefined : Math.min(20, f.edits), filled: f.filled ? 1 : undefined }, f.ts, f.screen)
  }

  // A request started (wrapped fetch / XMLHttpRequest): a response to the newest tap.
  netStart(): void {
    this.respond(false)
  }

  // A finished request; only failures (status >= 400, 0 = network error) and slow calls (> 3 s) become `net` events.
  net(method: string, url: string, status: number, ms: number): void {
    if (status > 0 && status < 400 && ms <= NET_SLOW_MS) return
    const { host, path } = netTarget(url)
    this.push('net', undefined, { m: method.toUpperCase().slice(0, 10), host, path, s: status, ms: Math.round(ms) })
    if ((status === 0 || status >= 400) && this.now() - this.lastTap.ts <= ERRTAP_MS && this.lastTap.screen === this.screen) this.signal('errtap')
  }

  // A touch that was neither a tap nor a scroll (PROTOCOL.md 4.1 touch classes). ts = the touch start.
  gesture(g: Gesture): void {
    this.touch()
    this.push('gesture', undefined, { k: g.k, dir: g.dir, dx: Math.round(g.dx), dy: Math.round(g.dy), ms: Math.round(g.ms), el: g.el, id: g.id, sc: g.sc === undefined ? undefined : Math.round(g.sc * 100) / 100 }, g.ts)
  }

  // A container a touch scrolled settled at a new offset. ts = the touch end.
  scrolled(s: Scrolled): void {
    this.touch()
    this.push('scroll', undefined, { el: s.el, id: s.id, off: Math.round(s.off), len: Math.round(s.len), vis: Math.round(s.vis), hz: s.hz ? 1 : undefined, pg: s.pg }, s.ts, s.screen)
  }

  // Self-cost samples (ms) for perf on close: the touch-end handler, a replay capture, a fingerprint walk.
  measure(kind: 'tap' | 'walk' | 'fp', ms: number): void {
    const a = this.cost[kind]
    a.push(ms)
    if (a.length > 256) a.shift()
  }

  private perf(): Record<string, number | undefined> {
    const c = this.cost
    return { tap: p95(c.tap), walk: p95(c.walk), fp: p95(c.fp), rb: c.rb, eb: c.eb }
  }

  get replayOn(): boolean {
    return this.cfg.replay !== false && this.loaded && this.active && this.consent !== 'denied' && !this.replay.off
  }

  // One replay capture (the walk of the current screen); true when it built a chunk (something changed).
  replayFrame(w: ReplayWalk): boolean {
    if (!this.replayOn) return false
    return !!this.replay.frame(this.sessionId, this.sampled, w, this.now())
  }

  get replayBuffer(): Replay {
    return this.replay
  }

  scroll(depth: number | null, drag: number): void {
    const s = this.screenStats
    if (depth != null) s.depth = Math.max(s.depth, Math.min(1, depth))
    s.drag += Math.abs(drag)
  }

  error(e: unknown, fatal = false): void {
    const err = e instanceof Error ? e : new Error(String(e))
    const stack = (err.stack ?? '')
      .split('\n')
      .slice(1, 6)
      .map((l) => l.trim().replace(/https?:\/\/[^\s)]+\//g, '').slice(0, 120))
    this.push('error', err.name, { msg: redact(err.message).slice(0, 200), fatal: fatal ? 1 : undefined, stack })
    this.signal(fatal ? 'crash' : 'error')
    if (!fatal) return
    this.persist()
    const out = this.replay.out
    if (out.length) this.st?.set(K.replay, JSON.stringify({ a: this.anon, why: 'crash', chunks: out.map((b) => b.c) })).catch(() => {})
  }

  purchase(p: { product: string; status: 'start' | 'done' | 'cancel' | 'fail' | 'shown' | 'pending' | 'not_shown'; price?: number; currency?: string; store?: string; trial?: boolean; renew?: boolean; conv?: boolean; at?: number; ps?: string; code?: string; sf?: string }): void {
    this.touch()
    this.push('purchase', p.product, { product: p.product, status: p.status, price: p.price, currency: p.currency, store: p.store, trial: p.trial ? 1 : undefined, renew: p.renew ? 1 : undefined, conv: p.conv ? 1 : undefined, at: p.at, ps: p.ps?.slice(0, 32), code: p.code?.slice(0, 40), sf: p.sf?.slice(0, 3) })
  }

  // What happened at the store's purchase sheet for one buy tap; outcomes map onto the purchase statuses.
  sheet(p: { product: string; outcome: SheetOutcome; priceString?: string; currency?: string; code?: string; storefront?: string; store?: string }): void {
    const status = SHEET_STATUS[p.outcome]
    if (!status) return
    this.purchase({ product: p.product, status, currency: p.currency, store: p.store, ps: p.priceString, code: p.code, sf: p.storefront })
  }

  // Store truth: each entitlement's latest purchase against a per-product watermark. A newer one is a done (renew unless it
  // is the subscription's first purchase, conv on the first paid period after a trial this install saw). Purchases from
  // before this install's first launch, and quiet ones (restores, the wrapped call's own done), only move the watermark.
  entitled(list: Entitled[], quiet = false, store = 'revenuecat'): void {
    if (!this.loaded) return void this.ready.then(() => this.entitled(list, quiet, store))
    let dirty = false
    for (const e of list) {
      const m = this.marks[e.product]
      if (!e.product || !(e.at > 0) || (m && m.t >= e.at)) continue
      if (!quiet && e.at >= this.firstSeen) this.purchase({ product: e.product, status: 'done', store, trial: e.trial, renew: !!m || (e.first !== undefined && e.at - e.first > 60_000), conv: !!m?.tr && !e.trial, at: e.at })
      this.marks[e.product] = e.trial ? { t: e.at, tr: 1 } : { t: e.at }
      dirty = true
    }
    if (dirty) this.st?.set(K.purchases, JSON.stringify(this.marks)).catch(() => {})
  }

  // Wireframes are recorded once per screen per sampled session.
  wantsSnapshot(screen: string): boolean {
    return this.sampled && this.consent === 'granted' && !this.snapped.has(screen)
  }

  snapshot(w: Omit<Wireframe, 'sessionId' | 'ts'>): void {
    if (!this.wantsSnapshot(w.screen)) return
    this.snapped.add(w.screen)
    this.snaps.push({ ...w, sessionId: this.sessionId, ts: this.now() })
    this.push('snapshot', w.screen, { n: w.nodes.length })
  }

  foreground(): void {
    this.touch()
    this.push('open')
    if (this.screen) {
      this.screenAt = this.now()
      this.push('screen', this.screen, { resume: 1 })
    }
    this.active = true
    this.schedule()
  }

  background(): void {
    this.settle(true)
    this.leave()
    this.push('close', undefined, { perf: this.perf() })
    this.active = false
    this.persist()
    this.flush()
  }

  setConsent(c: Consent): void {
    this.consent = c
    this.st?.set(K.consent, c).catch(() => {})
    if (c === 'denied') {
      this.queue = []
      this.snaps = []
      this.replay.clear()
      this.persist()
    } else if (c === 'granted') this.flush()
  }

  optOut(): void {
    this.setConsent('denied')
  }

  optIn(): void {
    this.setConsent('granted')
  }

  // Right to be forgotten (PROTOCOL.md 7): drops everything still on the device (queue, wireframes, replay ring and a
  // crash-saved ring), asks the server to delete what it recorded for this install (POST /analytics/v1/forget: events,
  // wireframes, replay) and, once it has, starts over as a new anonymous install. Works whatever the consent. Resolves
  // false when the server could not be reached; the id is kept so calling again retries.
  async forget(): Promise<boolean> {
    await this.ready
    this.queue = []
    this.snaps = []
    this.replay.clear()
    this.persist()
    await this.st?.remove(K.replay).catch(() => {})
    await this.inflight?.catch(() => {})
    if (this.base === null) return false
    const f = this.cfg.fetch ?? fetch
    const ok = await f(this.base + '/analytics/v1/forget', { method: 'POST', headers: { 'content-type': 'application/json', 'x-shotik-key': this.cfg.appKey }, body: JSON.stringify({ anonymousId: this.anon }) })
      .then((r) => r.ok)
      .catch(() => false)
    if (ok) await this.reset()
    return ok
  }

  // Sign-out: a new anonymous id and session, nothing of the old user kept.
  async reset(): Promise<void> {
    await this.flush()
    this.userId = null
    this.anon = 'anon_' + uid()
    this.sessionId = ''
    this.firstSeen = this.now()
    await this.st?.set(K.anon, this.anon).catch(() => {})
    this.touch()
  }

  flush(): Promise<void> {
    if (this.inflight) return this.inflight.then(() => (this.queue.length && !this.backoff ? this.flush() : undefined))
    this.inflight = this.send().finally(() => (this.inflight = null))
    return this.inflight
  }

  private async send(): Promise<void> {
    await this.ready
    this.settle(false)
    if (this.base === null || this.now() < this.retryAt || this.sending || this.consent !== 'granted' || (!this.queue.length && !this.snaps.length && !this.replay.out.length)) return
    this.sending = true
    const events = this.queue.slice(0, this.batch)
    const snaps = this.snaps.splice(0, 4)
    const f = this.cfg.fetch ?? fetch
    const headers = { 'content-type': 'application/json', 'x-shotik-key': this.cfg.appKey }
    let shrunk = false
    try {
      if (events.length) {
        const body = JSON.stringify(pack({ anonymousId: this.anon, userId: this.userId, firstSeen: this.firstSeen, device: this.cfg.device?.(), events }))
        const r = await f(this.base + '/analytics/v1/events', { method: 'POST', headers, body })
        if (r.status === 413 && events.length > 1) {
          this.batch = Math.max(1, Math.floor(events.length / 2))
          shrunk = true
        } else {
          if (!r.ok && r.status < 500 && r.status !== 429) {
            if (this.cfg.debug) console.warn('[shotik] dropped batch', r.status)
          } else if (!r.ok) {
            this.hold(r)
            throw new Error(String(r.status))
          } else {
            this.cost.eb += body.length
            this.batch = BATCH
          }
          this.queue.splice(0, events.length)
        }
      }
      while (snaps.length) {
        const r = await f(this.base + '/analytics/v1/snapshots', { method: 'POST', headers, body: JSON.stringify({ anonymousId: this.anon, ...snaps[0] }) })
        if (!r.ok && (r.status >= 500 || r.status === 429)) {
          this.hold(r)
          throw new Error(String(r.status))
        }
        snaps.shift()
      }
      await this.sendReplay(f, headers)
      this.backoff = 0
      this.persist()
    } catch {
      this.snaps.unshift(...snaps)
      this.backoff = Math.min(this.backoff + 1, 5)
    } finally {
      this.sending = false
    }
    if ((shrunk || this.queue.length >= BATCH) && !this.backoff) return this.send()
  }

  // Replay chunks (PROTOCOL.md 4.7), up to 8 requests per flush. 403: replay is off or over quota for this app, so nothing
  // more is captured or sent until the next launch. Wi-Fi only: held until wifi() says so.
  private async sendReplay(f: typeof fetch, headers: Record<string, string>): Promise<void> {
    const R = this.replay
    if (!R.out.length || R.off) return
    const opt = this.cfg.replay
    if (opt && opt.wifiOnly && !(await (this.cfg.wifi?.() ?? Promise.resolve(false)).catch(() => false))) return
    for (let n = 0; n < REPLAY_REQS; n++) {
      const b = R.take()
      if (!b) return
      const body = '{"v":1,"a":' + JSON.stringify(this.anon) + ',"why":"' + b.why + '","chunks":[' + b.items.map((i) => i.s).join(',') + ']}'
      const r = await f(this.base + '/analytics/v1/replay', { method: 'POST', headers, body })
      if (r.status === 403) return R.clear(true)
      if (!r.ok && (r.status >= 500 || r.status === 429)) {
        this.hold(r)
        throw new Error(String(r.status))
      }
      if (r.ok) this.cost.rb += body.length
      R.done(b.items)
    }
  }

  stop(): void {
    this.settle(true)
    this.active = false
    if (this.timer) clearTimeout(this.timer)
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.persist()
  }

  get ids(): { anonymousId: string; sessionId: string; userId: string | null } {
    return { anonymousId: this.anon, sessionId: this.sessionId, userId: this.userId }
  }

  get pending(): number {
    return this.queue.length
  }

  whenReady(): Promise<void> {
    return this.ready
  }
}
