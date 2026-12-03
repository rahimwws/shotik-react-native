// Shotik analytics wire format, shared by the SDK and the server (imported there as wire.ts). No imports, no platform
// code. A batch is dictionary-packed: every repeated string (screen, element, event name, session id) is sent once per
// batch and referenced by index, timestamps are deltas, and props keep short keys. React Native has no gzip without
// native code, so this is the compression: about 6x smaller than plain JSON on tap-heavy batches.

export const WIRE_VERSION = 1

// Event types. Codes are the array position, so append only.
export const TYPES = ['session', 'open', 'close', 'screen', 'leave', 'tap', 'rage', 'scroll', 'error', 'slow', 'purchase', 'custom', 'identify', 'snapshot', 'net', 'field', 'state', 'gesture'] as const
export type EventType = (typeof TYPES)[number]

export interface DeviceContext {
  platform?: string
  os?: string
  model?: string
  app?: string
  build?: string
  locale?: string
  tz?: string
  w?: number
  h?: number
  // Release context (additive, 2026-11-29): the running OTA update id (absent on the embedded bundle), its channel, the
  // runtime version, the SDK as '<platform sdk>/<version>' (e.g. 'rn/0.2.0'), the UTC offset in minutes (east positive,
  // UTC+8 = 480), and dev: 1 in development builds.
  ota?: string
  ch?: string
  rt?: string
  sdk?: string
  tzo?: number
  dev?: 1
}

// Props by type (all optional, short keys keep batches small):
//   session  { first: 1 on the first session of this install, store: 'none' | 'error' when the id can't persist }
//   screen   { from, ms (ready time) }               leave { dur, depth (0..1), drag (pt), stalls, maxStall }
//   tap      { el, x, y, nx, ny (0..1000), id, label, dead: 1, input: 1, resp (ms to the first response) }   rage { el, id, label, n, x, y }
//            id is the stable element key (testID, nativeID or a structural hash); el and label are for display; x, y, nx, ny absent when masked
//   error    { msg, fatal: 1, stack (top frames, no values) }          slow { ms, kind: 'ready' | 'stall' }
//   purchase { product, status: start | shown | done | cancel | pending | fail | not_shown, price, currency, store, trial: 1, renew: 1, conv: 1, at (store purchase ms),
//            ps (the store's localized price string as shown, <= 32), code (error code on fail / not_shown, <= 40), sf (storefront country, ISO 3166 alpha-2 or alpha-3) }
//            shown = the store sheet was presented; done = confirmed; cancel = the user cancelled; pending = Ask to Buy / SCA; not_shown = the product didn't load, so no sheet
//   custom   free-form (no PII by contract)                             identify { traits }
//   net      { m (method), host, path (template, no query), s (status, 0 = network error), ms }: failures and slow calls only
//   field    { id, el, ms (focused), edits (<= 20, none on secure inputs), filled: 1 }: one per focus span, never a value or length
//   state    { h (32-bit hash, 8 hex chars), n }: the visible interactive element set changed on the same screen
//   gesture  { k: long | swipe | pan | pinch, dir: left | right | up | down | in | out, dx, dy (pt), ms, el, id, sc (pinch scale) }: never a position
//   scroll   { el, id, off, len, vis (pt), hz: 1, pg (pager page) }: a container settled at a new offset after a touch scrolled it
//   close    { perf: { tap, walk, fp (p95 ms), rb, eb (replay / event bytes sent this session) } }
export interface WireEvent {
  seq: number
  ts: number
  type: EventType
  sessionId: string
  name?: string
  screen?: string
  props?: Record<string, unknown>
  // 'test': a connection check (ShotikAnalytics.sendTestEvent, Shotik's "Send test event"). The server keeps test events apart,
  // so they prove the key and the path work and never count as a user, a session or a metric.
  kind?: 'test'
}

export interface Batch {
  anonymousId: string
  userId?: string | null
  firstSeen?: number
  device?: DeviceContext
  events: WireEvent[]
}

// [dt, type, seq, session, screen, name, props]; string slots are dictionary indexes, -1 = absent.
// The optional 8th slot is 1 for a test event; older servers ignore it.
export type PackedEvent = [number, number, number, number, number, number, Record<string, unknown> | 0, 1?]
export interface PackedBatch {
  v: 1
  a: string
  u?: string | null
  f?: number
  c?: DeviceContext
  t0: number
  d: string[]
  e: PackedEvent[]
}

const PACKED_PROPS = ['el', 'label', 'from']

export function pack(b: Batch): PackedBatch {
  const d: string[] = []
  const ix = new Map<string, number>()
  const s = (v: unknown): number => {
    if (typeof v !== 'string') return -1
    let i = ix.get(v)
    if (i === undefined) {
      i = d.length
      d.push(v)
      ix.set(v, i)
    }
    return i
  }
  const t0 = b.events.length ? b.events[0].ts : 0
  let prev = t0
  const e = b.events.map((ev): PackedEvent => {
    const dt = ev.ts - prev
    prev = ev.ts
    let p: Record<string, unknown> | 0 = 0
    if (ev.props) {
      p = {}
      for (const k in ev.props) {
        const v = ev.props[k]
        if (v === undefined) continue
        p[k] = PACKED_PROPS.includes(k) && typeof v === 'string' ? s(v) : v
      }
    }
    const row: PackedEvent = [dt, TYPES.indexOf(ev.type), ev.seq, s(ev.sessionId), s(ev.screen), s(ev.name), p]
    if (ev.kind === 'test') row.push(1)
    return row
  })
  return { v: 1, a: b.anonymousId, u: b.userId ?? null, f: b.firstSeen, c: b.device, t0, d, e }
}

export function unpack(p: PackedBatch): Batch {
  const str = (i: number) => (i >= 0 && i < p.d.length ? p.d[i] : undefined)
  let ts = p.t0
  const events = p.e.map(([dt, type, seq, sess, screen, name, props, test]): WireEvent => {
    ts += dt
    let pr: Record<string, unknown> | undefined
    if (props) {
      pr = {}
      for (const k in props) pr[k] = PACKED_PROPS.includes(k) && typeof props[k] === 'number' ? str(props[k] as number) : props[k]
    }
    return { seq, ts, type: TYPES[type] ?? 'custom', sessionId: str(sess) ?? '', screen: str(screen), name: str(name), props: pr, ...(test === 1 && { kind: 'test' as const }) }
  })
  return { anonymousId: p.a, userId: p.u ?? null, firstSeen: p.f, device: p.c, events }
}

// Session wireframe: a privacy-safe picture of one screen. Text is a bar with no characters, images are boxes, inputs
// never carry their value. Node: [kind, x, y, w, h, fill?, radius?]. Kinds: v view, t text, i image, b button, n input, s scroll.
export type WireNode = [string, number, number, number, number, string?, number?]
export interface Wireframe {
  sessionId: string
  screen: string
  ts: number
  w: number
  h: number
  dark?: boolean
  nodes: WireNode[]
}

// Wireframe replay (PROTOCOL.md 4.7): POST /analytics/v1/replay. A keyframe per screen, then diffs of changed nodes keyed by
// a stable key (base36 FNV-1a of kind + host index path). KeyedNode: [key, kind, x, y, w, h, fill?, radius?, in?]; with in
// (a scroll container's key) x, y are in that container's content space. Kinds as WireNode plus w (web view).
export type KeyedNode = [string, string, number, number, number, number, (string | null)?, (number | null)?, (string | null)?]
export interface ReplayScroll {
  node: string
  y: number
  x?: number
}
export interface ReplayRun {
  after: string | null
  nodes: KeyedNode[]
}
export interface ReplayChunk {
  sess: string
  seq: number
  t: number
  keyframe?: { screen: string; w: number; h: number; nodes: KeyedNode[] }
  diff?: { add?: ReplayRun[]; rm?: string[]; mv?: [string, number, number][] }
  scroll?: ReplayScroll[]
}
export type ReplayWhy = 'sample' | 'rage' | 'dead' | 'unresponsive' | 'errtap' | 'error' | 'crash'
export interface ReplayUpload {
  v: 1
  a: string
  why: ReplayWhy
  chunks: ReplayChunk[]
}

// The picture after applying a chunk to the previous one (PROTOCOL.md 4.7): draw-ordered nodes and scroll offsets. Shared
// by the SDK tests and the server's player.
export interface ReplayPicture {
  screen: string
  w: number
  h: number
  nodes: KeyedNode[]
  scroll: Record<string, { x: number; y: number }>
}

export function applyChunk(prev: ReplayPicture | null, c: ReplayChunk): ReplayPicture | null {
  let pic: ReplayPicture | null
  if (c.keyframe) pic = { screen: c.keyframe.screen, w: c.keyframe.w, h: c.keyframe.h, nodes: c.keyframe.nodes.slice(), scroll: {} }
  else if (prev) pic = { ...prev, nodes: prev.nodes.slice(), scroll: { ...prev.scroll } }
  else return null
  const d = c.diff
  if (d) {
    const gone = new Set(d.rm ?? [])
    for (const r of d.add ?? []) for (const n of r.nodes) gone.add(n[0])
    let nodes = pic.nodes.filter((n) => !gone.has(n[0]))
    for (const r of d.add ?? []) {
      const i = r.after === null ? 0 : nodes.findIndex((n) => n[0] === r.after) + 1
      nodes = nodes.slice(0, i).concat(r.nodes, nodes.slice(i))
    }
    if (d.mv?.length) {
      const mv = new Map(d.mv.map((m) => [m[0], m]))
      nodes = nodes.map((n) => {
        const m = mv.get(n[0])
        if (!m) return n
        const k = n.slice() as KeyedNode
        k[2] = m[1]
        k[3] = m[2]
        return k
      })
    }
    pic.nodes = nodes
  }
  for (const s of c.scroll ?? []) pic.scroll[s.node] = { x: s.x ?? 0, y: s.y }
  return pic
}
