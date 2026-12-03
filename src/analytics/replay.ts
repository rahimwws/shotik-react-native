// Wireframe replay (PROTOCOL.md 4.7): turns walks into keyframe / diff chunks and decides where they go. A sampled session
// sends every chunk; any other session keeps the last 30 s in a ring (<= 1 MB, starting at a keyframe) and releases it
// only when a signal fires (rage, dead, unresponsive or error tap, error, crash). Platform-free, like core.ts.

import type { KeyedNode, ReplayChunk, ReplayRun, ReplayScroll, ReplayWhy } from './wire'

export interface ReplayWalk {
  screen: string
  w: number
  h: number
  nodes: KeyedNode[]
  scroll: ReplayScroll[]
}

// A built chunk with its JSON (encoded once, when it is made) and why it is being sent.
export interface Built {
  c: ReplayChunk
  s: string
  key: boolean
  why: ReplayWhy
}

export const RING_MS = 30_000
export const MAX_BYTES = 1 << 20
const TAIL_MS = 5000
const BODY = 64 * 1024
const KEY_SHARE = 0.6
const REKEY_MS = RING_MS / 2
// A later signal inside the 5 s tail relabels its release when it ranks higher (a rage burst first releases on its
// unresponsive taps).
const RANK: ReplayWhy[] = ['sample', 'unresponsive', 'dead', 'errtap', 'rage', 'error', 'crash']

const same = (a: KeyedNode, b: KeyedNode) => a[1] === b[1] && a[4] === b[4] && a[5] === b[5] && (a[6] ?? null) === (b[6] ?? null) && (a[7] ?? null) === (b[7] ?? null) && (a[8] ?? null) === (b[8] ?? null)
const at = (s: ReplayScroll) => (s.x ?? 0) + ',' + s.y

export class Replay {
  out: Built[] = []
  off = false
  private ring: Built[] = []
  private why: ReplayWhy = 'sample'
  private sess = ''
  private seq = 0
  private prev: Map<string, KeyedNode> | null = null
  private screen = ''
  private offsets = new Map<string, string>()
  private lastKey = 0
  private tail = 0

  // One capture. Returns the chunk it built, or null when nothing changed since the last one.
  frame(sess: string, sampled: boolean, w: ReplayWalk, t: number): ReplayChunk | null {
    if (this.off) return null
    if (sess !== this.sess) {
      this.sess = sess
      this.seq = 0
      this.prev = null
      this.ring = []
      this.tail = 0
    }
    const ring = !sampled && t > this.tail
    const next = new Map<string, KeyedNode>()
    for (const n of w.nodes) next.set(n[0], n)
    let key = !this.prev || w.screen !== this.screen || (ring && t - this.lastKey > REKEY_MS)
    let c: ReplayChunk | null = null
    if (!key) {
      const prev = this.prev!
      const scroll = w.scroll.filter((s) => this.offsets.get(s.node) !== at(s) && (this.offsets.has(s.node) || s.y || s.x))
      const rm: string[] = []
      for (const k of prev.keys()) if (!next.has(k)) rm.push(k)
      const add: ReplayRun[] = []
      const mv: [string, number, number][] = []
      let run: ReplayRun | null = null
      let adds = 0
      for (let i = 0; i < w.nodes.length; i++) {
        const n = w.nodes[i]
        const p = prev.get(n[0])
        if (p && same(p, n)) {
          if (p[2] !== n[2] || p[3] !== n[3]) mv.push([n[0], n[2], n[3]])
          run = null
          continue
        }
        adds++
        if (!run) add.push((run = { after: i ? w.nodes[i - 1][0] : null, nodes: [] }))
        run.nodes.push(n)
      }
      if (adds > KEY_SHARE * w.nodes.length) key = true
      else if (adds || rm.length || mv.length || scroll.length) {
        const diff: NonNullable<ReplayChunk['diff']> = {}
        if (add.length) diff.add = add
        if (rm.length) diff.rm = rm
        if (mv.length) diff.mv = mv
        c = { sess, seq: this.seq + 1, t, ...(adds || rm.length || mv.length ? { diff } : {}), ...(scroll.length ? { scroll } : {}) }
      }
    }
    if (key) {
      const sc = w.scroll.filter((s) => s.y || s.x)
      c = { sess, seq: this.seq + 1, t, keyframe: { screen: w.screen, w: w.w, h: w.h, nodes: w.nodes }, ...(sc.length ? { scroll: sc } : {}) }
      this.lastKey = t
    }
    this.prev = next
    this.screen = w.screen
    this.offsets.clear()
    for (const s of w.scroll) this.offsets.set(s.node, at(s))
    if (!c) return null
    this.seq = c.seq
    const b: Built = { c, s: JSON.stringify(c), key, why: sampled ? 'sample' : this.why }
    if (ring) {
      this.ring.push(b)
      this.trimRing(t)
    } else {
      this.out.push(b)
      this.cap(this.out)
    }
    return c
  }

  // A signal releases the ring to the outbox; chunks built in the next 5 s follow it.
  signal(why: ReplayWhy, t: number): void {
    if (this.off) return
    if (t <= this.tail) {
      if (RANK.indexOf(why) <= RANK.indexOf(this.why)) return
      for (const b of this.out) if (b.why === this.why && b.c.sess === this.sess) b.why = why
      this.why = why
      return
    }
    this.why = why
    this.tail = t + TAIL_MS
    for (const b of this.ring) this.out.push({ ...b, why })
    this.ring = []
    this.cap(this.out)
  }

  // Ring: drop everything before the newest keyframe that is at least 30 s old (a keyframe is re-taken every 15 s, so the
// ring spans 30-45 s), then keep it under 1 MB.
  private trimRing(t: number): void {
    let k = -1
    for (let i = 0; i < this.ring.length; i++) if (this.ring[i].key && this.ring[i].c.t <= t - RING_MS) k = i
    if (k > 0) this.ring.splice(0, k)
    this.cap(this.ring)
  }

  // Over 1 MB: drop the oldest chunks, then up to the next keyframe, so what stays starts decodable. Emptied: the next
  // capture is a keyframe.
  private cap(list: Built[]): void {
    let bytes = 0
    for (const b of list) bytes += b.s.length
    if (bytes <= MAX_BYTES) return
    let i = 0
    while (i < list.length && bytes > MAX_BYTES) bytes -= list[i++].s.length
    while (i < list.length && !list[i].key) i++
    list.splice(0, i)
    if (!list.length) this.prev = null
  }

  get ringBytes(): number {
    let n = 0
    for (const b of this.ring) n += b.s.length
    return n
  }

  // The next request: consecutive outbox chunks with one why, up to 64 KB (a larger single chunk goes alone).
  take(): { why: ReplayWhy; items: Built[] } | null {
    if (!this.out.length) return null
    const why = this.out[0].why
    const items: Built[] = []
    let n = 0
    for (const b of this.out) {
      if (b.why !== why || (items.length && n + b.s.length > BODY)) break
      items.push(b)
      n += b.s.length
    }
    return { why, items }
  }

  done(items: Built[]): void {
    const sent = new Set(items)
    this.out = this.out.filter((b) => !sent.has(b))
  }

  restore(why: ReplayWhy, chunks: ReplayChunk[]): void {
    this.out = chunks.map((c): Built => ({ c, s: JSON.stringify(c), key: !!c.keyframe, why })).concat(this.out)
  }

  // Consent denied, or stop (a 403: replay off or over quota) until the next launch.
  clear(stop = false): void {
    this.out = []
    this.ring = []
    this.prev = null
    if (stop) this.off = true
  }
}
