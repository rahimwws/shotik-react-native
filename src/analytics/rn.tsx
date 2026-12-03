// React Native glue for Shotik analytics: automatic capture with no native code. Taps come from one capture-phase
// touch listener on a root View (element identity from the React fiber of the touched view), screens from React
// Navigation / Expo Router state, app open and close from AppState, crashes from the global error handler, stalls
// from a 500 ms timer's drift, purchases from RevenueCat, and wireframes from the host tree's DOM API. Non-tap touches
// become gestures or settled scroll offsets, and wireframe replay diffs the host tree after interactions (PROTOCOL.md 4.7).
// Every handler is O(depth) and allocation-light; uploads happen off the touch path.

import { Component, createElement, useEffect } from 'react'
import type { ReactNode } from 'react'
import { AppState, Dimensions, Linking, Platform, StyleSheet, View } from 'react-native'
import type { AppStateStatus, GestureResponderEvent } from 'react-native'
import { Analytics, SDK_VERSION } from './core'
import type { AnalyticsConfig, Consent, Entitled, Storage } from './core'
import { idWords, redact } from './privacy'
import type { DeviceContext, KeyedNode, ReplayScroll, WireNode } from './wire'
import { registerAnalytics } from '../client'

type Fiber = {
  type: unknown
  tag: number
  memoizedProps: Record<string, unknown> | string | null
  return: Fiber | null
  child: Fiber | null
  sibling: Fiber | null
  index: number
  stateNode: unknown
  alternate?: Fiber | null
  memoizedState?: unknown
}

type Labels = NonNullable<AnalyticsConfig['labels']>
let client: Analytics | null = null
let labelMode: Labels = 'a11y'
const off: (() => void)[] = []

const opt = <T,>(load: () => T): T | null => {
  try {
    return load()
  } catch {
    return null
  }
}

// Optional native modules: Metro only treats a require() as optional when it sits directly inside a try block.
function storage(): Storage | undefined {
  let a = null
  try {
    const m = require('@react-native-async-storage/async-storage')
    a = m?.default ?? m
  } catch {}
  if (a?.getItem) return { get: (k) => a.getItem(k), set: (k, v) => a.setItem(k, v), remove: (k) => a.removeItem(k) }
  let mm = null
  try {
    const m = require('react-native-mmkv')
    mm = m.createMMKV ? m.createMMKV({ id: 'shotik' }) : new m.MMKV({ id: 'shotik' })
  } catch {}
  if (mm?.getString) return { get: async (k) => mm.getString(k) ?? null, set: async (k, v) => mm.set(k, v), remove: async (k) => void (mm.remove ?? mm.delete).call(mm, k) }
  // The keychain is a last resort: small values only, and it throws in unsigned simulator builds (reported as store: 'error').
  let s = null
  try {
    s = require('expo-secure-store')
  } catch {}
  if (s?.getItemAsync) return { get: (k) => s.getItemAsync(k), set: (k, v) => s.setItemAsync(k, v), remove: (k) => s.deleteItemAsync(k) }
  return undefined
}

function device(): DeviceContext {
  let d = null
  let a = null
  let u = null
  try {
    d = require('expo-device')
  } catch {}
  try {
    a = require('expo-application')
  } catch {}
  try {
    u = require('expo-updates')
  } catch {}
  const o = Intl.DateTimeFormat().resolvedOptions()
  const { width, height } = Dimensions.get('window')
  const ota = u && !u.isEmbeddedLaunch && typeof u.updateId === 'string' ? u.updateId : undefined
  return { platform: Platform.OS, os: d?.osVersion ?? String(Platform.Version), model: d?.modelName ?? undefined, app: a?.nativeApplicationVersion ?? undefined, build: a?.nativeBuildVersion ?? undefined, locale: o.locale, tz: o.timeZone, w: Math.round(width), h: Math.round(height), ota, ch: u?.channel || undefined, rt: u?.runtimeVersion || undefined, sdk: 'rn/' + SDK_VERSION, tzo: -new Date().getTimezoneOffset(), dev: (globalThis as { __DEV__?: boolean }).__DEV__ ? 1 : undefined }
}

// Wi-Fi only replay uploads (PROTOCOL.md 4.7): @react-native-community/netinfo, else expo-network; neither installed: never.
function wifi(): Promise<boolean> {
  let n = null
  try {
    const m = require('@react-native-community/netinfo')
    n = m?.default ?? m
  } catch {}
  if (n?.fetch) return n.fetch().then((s: { type?: string }) => s?.type === 'wifi' || s?.type === 'ethernet')
  let x = null
  try {
    x = require('expo-network')
  } catch {}
  if (x?.getNetworkStateAsync) return x.getNetworkStateAsync().then((s: { type?: string }) => s?.type === 'WIFI' || s?.type === 'ETHERNET')
  return Promise.resolve(false)
}

// Fiber helpers

const nameOf = (t: unknown): string | null => {
  if (!t || typeof t === 'string') return null
  const o = t as { displayName?: string; name?: string; render?: { displayName?: string; name?: string }; type?: unknown }
  return o.displayName || o.name || o.render?.displayName || o.render?.name || (o.type ? nameOf(o.type) : null)
}
const GENERIC = /^(View|Text|Image|Animated.*|AnimatedComponent.*|Pressable|Touchable.*|TouchableOpacity|Fragment|Memo|ForwardRef|Unknown|ScrollView|SafeAreaView|.{0,2}|.*Provider|.*Context|Screen.*|Navigation.*|Stack.*|Route.*|ShotikMask|ShotikAnalyticsRoot)$/
const PRESS_HOST = /^(RNGestureHandlerButton|RCTSwitch|Switch|AndroidSwitch)$/
const INPUT = /TextInput/
const handles = (p: Record<string, unknown>) => !!(p.onPress || p.onPressIn || p.onLongPress || p.onClick || p.onResponderRelease || p.onValueChange || p.accessibilityRole === 'button' || p.role === 'button' || p.accessibilityRole === 'link')
// A press handler is a fiber with real press props or a host component known to be pressable, never a component name:
// providers such as GestureHandlerRootView or React 19's LinkingContext sit above every tap. Scroll hosts carry responder
// props for scrolling, not pressing. A GestureDetector (`gesture` prop) counts.
const isHandler = (f: Fiber, p: Record<string, unknown>) => (typeof f.type === 'string' ? PRESS_HOST.test(f.type) || (!/Scroll/.test(f.type) && handles(p)) : handles(p) || !!p.gesture)
const isText = (f: Fiber) => typeof f.type === 'string' && /Text$/.test(f.type) && !INPUT.test(f.type)

function textUnder(f: Fiber | null, max = 40): string {
  const out: string[] = []
  let n = 0
  const walk = (x: Fiber | null) => {
    while (x && n++ < 60 && out.join(' ').length < max) {
      const p = x.memoizedProps
      if (x.tag === 6 && typeof p === 'string') out.push(p)
      else if (x.type === 'RCTText' && typeof p === 'object' && p && typeof p.children === 'string') out.push(p.children)
      else walk(x.child)
      x = x.sibling
    }
  }
  walk(f?.child ?? null)
  return out.join(' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

const fnv = (s: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}
const hash = (s: string) => fnv(s).toString(36)

// id: testID, else nativeID, else a hash of the fiber index path from the pressable up (list rows collapse to one id).
// It ignores labels and component names, so it survives locale switches and minified release builds. A tap nothing
// handles takes its ids only from the touched element (up to the next host view) and a label only when it hit text.
// labels (PROTOCOL.md §7): 'a11y' the accessibility label or a testID-derived name, 'visible' also the visible text, 'none'.
// masked: inside <ShotikMask> or a secure text input (no label, no tap position); secure: a secureTextEntry input.
export function describeTarget(target: Fiber | null, labels: Labels = labelMode): { el: string; id: string; label?: string; dead: boolean; input: boolean; masked: boolean; secure: boolean; scroll: Fiber | null } {
  let f = target
  let handler: Fiber | null = null
  let tid: string | undefined
  let a11y: string | undefined
  let nid: string | undefined
  let path: (number | string)[] = []
  let masked = false
  let secure = false
  let input = false
  let scroll: Fiber | null = null
  let own: { tid?: string; nid?: string; a11y?: string } | null = null
  const names: string[] = []
  for (let d = 0; f && d < 80; d++, f = f.return) {
    const p = (typeof f.memoizedProps === 'object' && f.memoizedProps) || {}
    const name = nameOf(f.type)
    if (!handler && !own && d > 0 && typeof f.type === 'string') own = { tid, nid, a11y }
    if (f.type === ShotikMask || p.shotikMask) masked = true
    if ((name && INPUT.test(name)) || (typeof f.type === 'string' && /TextInput/.test(f.type))) input = true
    if (p.secureTextEntry === true) secure = true
    if (!scroll && (f.stateNode as { _scrollMetrics?: unknown } | null)?._scrollMetrics) scroll = f
    if (!handler && isHandler(f, p)) (handler = f), (path = [])
    path.push('cellKey' in p && 'item' in p ? '*' : f.index)
    if (!handler || handler === f) {
      if (!tid && typeof p.testID === 'string' && !p.testID.startsWith('shotik-mask')) tid = p.testID
      if (!nid && typeof p.nativeID === 'string' && p.nativeID !== 'shotik-mask') nid = p.nativeID
      if (!a11y && typeof (p.accessibilityLabel ?? p['aria-label']) === 'string') a11y = String(p.accessibilityLabel ?? p['aria-label'])
    }
    if (handler && name && names.length < 2 && !GENERIC.test(name)) names.push(name)
  }
  if (!handler && own) ({ tid, nid, a11y } = own)
  const hide = masked || secure || input || labels === 'none'
  const raw = hide ? '' : a11y || (labels === 'visible' ? (handler ? textUnder(handler) : target && isText(target) ? textUnder(target) : '') : tid ? idWords(tid) : '')
  const label = raw ? redact(raw).replace(/\d/g, '#').slice(0, 40) : undefined
  const el = input ? 'TextInput' : names.reverse().join('>') || (handler ? nameOf(handler.type) || 'Pressable' : 'View')
  return { el: el + (tid ? '#' + tid : ''), id: tid ?? nid ?? 'h' + hash(path.join('.')), label, dead: !handler && !input, input, masked: masked || secure, secure, scroll }
}

// UI-state fingerprint (PROTOCOL.md §4.1 state): FNV-1a 32 of the sorted set of interactive elements visible in the window
// (testID, nativeID, else "h" + hash of the index path from the nearest navigator screen) plus "c" + key per visible
// list cell. Hidden subtrees are skipped: inactive react-native-screens, a11y-hidden stack cards, display: none, hidden
// Offscreen/Activity. Layout comes from the DOM API or nativeFabricUIManager; without it (old architecture) every mounted
// element counts. Pure pointer walking, no allocation per fiber; null past MAX_FIBERS.
const MAX_FIBERS = 30_000
type Rect = { x: number; y: number; width: number; height: number }
const none = (s: unknown): boolean => !!s && typeof s === 'object' && (Array.isArray(s) ? s.length < 6 && s.some(none) : (s as { display?: string }).display === 'none')
const hidden = (f: Fiber, p: Record<string, unknown>) => (f.tag === 22 && f.memoizedState != null) || p.activityState === 0 || p.accessibilityElementsHidden === true || p['aria-hidden'] === true || p.importantForAccessibility === 'no-hide-descendants' || (typeof f.type === 'string' && none(p.style))
function rectOf(f: Fiber): Rect | null {
  const s = f.stateNode as (HostEl & { node?: unknown; canonical?: { publicInstance?: HostEl | null } }) | null
  const el = s?.canonical?.publicInstance ?? s
  if (el?.getBoundingClientRect) return el.getBoundingClientRect()
  const ui = (globalThis as { nativeFabricUIManager?: { getBoundingClientRect?: (n: unknown, t: boolean) => number[] | undefined } }).nativeFabricUIManager
  const r = s?.node ? ui?.getBoundingClientRect?.(s.node, true) : undefined
  return r ? { x: r[0], y: r[1], width: r[2], height: r[3] } : null
}
const shown = (f: Fiber | null, W: number, H: number) => {
  let h = f
  for (let i = 0; h && typeof h.type !== 'string' && i < 8; i++) h = h.child
  const r = h && typeof h.type === 'string' ? rectOf(h) : null
  return !r || (r.width > 0 && r.height > 0 && r.x < W && r.x + r.width > 0 && r.y < H && r.y + r.height > 0)
}

// A walk that can stop between nodes: step(until) works until pnow() passes until and returns true once the tree is done.
type Stepper<T> = { step(until: number): boolean; result(): T }

// Identity ids for props objects: React keeps a host fiber's memoizedProps object while its subtree does not re-render.
const pid = new WeakMap<object, number>()
let pids = 0
const mix = (h: number, v: number) => Math.imul(h ^ v, 16777619) >>> 0

// Subtree hashes, the dirty check of replay captures: a host fiber's hash covers its own props object and every host fiber
// below it, so a subtree that did not re-render keeps its hash. Both sides of a fiber map to it (an element holds either).
export function treeHasher(root: Fiber | null): Stepper<Map<Fiber, number> | null> | null {
  if (!root) return null
  const out = new Map<Fiber, number>()
  const acc: number[] = [0]
  let f = root.child
  let d = 0
  let seen = 0
  let over = false
  const step = (until: number): boolean => {
    for (let k = 1; f; k++) {
      if ((k & 31) === 0 && pnow() >= until) return false
      if (++seen > MAX_FIBERS) return (over = true)
      const p = props(f)
      if (typeof f.type === 'string') {
        let id = pid.get(p)
        if (!id) pid.set(p, (id = ++pids))
        acc.push(mix(2166136261, id))
      }
      if (f.child && !hidden(f, p)) {
        f = f.child
        d++
        continue
      }
      while (f) {
        if (typeof f.type === 'string') {
          const h = acc.pop()!
          out.set(f, h)
          if (f.alternate) out.set(f.alternate, h)
          acc[acc.length - 1] = mix(acc[acc.length - 1], h)
        }
        if (f.sibling) {
          f = f.sibling
          break
        }
        f = f.return
        if (--d < 0) f = null
      }
    }
    return true
  }
  return { step, result: () => (over ? null : out) }
}

type Fingerprint = { h: string; n: number }

export function uiFingerprint(root: Fiber | null, W: number, H: number): Fingerprint | null {
  const w = fingerprintWalker(root, W, H)
  if (!w) return null
  w.step(Infinity)
  return w.result()
}

// The same walk as a stepper (time-sliced walks below): step(until) stops once pnow() passes until and returns true when
// the tree is done.
export function fingerprintWalker(root: Fiber | null, W: number, H: number): Stepper<Fingerprint | null> | null {
  if (!root) return null
  const ids: string[] = []
  const idx: number[] = []
  const bnd: number[] = [-1]
  let f = root.child
  let d = 0
  let seen = 0
  let over = false
  const step = (until: number): boolean => {
    for (let k = 1; f; k++) {
      if ((k & 15) === 0 && pnow() >= until) return false
      if (++seen > MAX_FIBERS) {
        over = true
        return true
      }
      idx[d] = f.index
      const p = (typeof f.memoizedProps === 'object' && f.memoizedProps) || {}
      let into = !hidden(f, p)
      if (into) {
        if (p.route && p.navigation) bnd.push(d)
        if ('cellKey' in p && 'item' in p) {
          if (shown(f, W, H)) ids.push('c' + String(p.cellKey))
          else into = false
        } else if (typeof f.type === 'string' && isHandler(f, p) && shown(f, W, H)) ids.push(typeof p.testID === 'string' ? p.testID : typeof p.nativeID === 'string' ? p.nativeID : 'h' + hash(idx.slice(bnd[bnd.length - 1] + 1, d + 1).join('.')))
      }
      if (into && f.child) {
        f = f.child
        d++
        continue
      }
      while (f) {
        if (bnd[bnd.length - 1] === d) bnd.pop()
        if (f.sibling) {
          f = f.sibling
          break
        }
        f = f.return
        if (--d < 0) f = null
      }
    }
    return true
  }
  const result = (): Fingerprint | null => {
    if (over) return null
    ids.sort()
    let s = ''
    let n = 0
    for (let i = 0; i < ids.length; i++) if (ids[i] !== ids[i - 1]) (s += ids[i] + '\n'), n++
    return { h: fnv(s).toString(16).padStart(8, '0'), n }
  }
  return { step, result }
}

// Wireframes from the host tree (React Native DOM API, RN 0.82+ new architecture). Unavailable: no snapshot.
type HostEl = { tagName?: string; children?: ArrayLike<HostEl>; getBoundingClientRect?: () => { x: number; y: number; width: number; height: number }; __internalInstanceHandle?: Fiber }
function wireframe(root: HostEl): WireNode[] | null {
  if (!root?.getBoundingClientRect || !root.children) return null
  const out: WireNode[] = []
  const { width: W, height: H } = Dimensions.get('window')
  const visit = (el: HostEl) => {
    if (out.length >= 450) return
    const r = el.getBoundingClientRect?.()
    if (!r || r.width < 2 || r.height < 2 || r.y > H || r.y + r.height < 0 || r.x > W || r.x + r.width < 0) return
    const fib = el.__internalInstanceHandle
    const p = (fib && typeof fib.memoizedProps === 'object' && fib.memoizedProps) || {}
    const st = (StyleSheet.flatten(p.style as never) ?? {}) as Record<string, unknown>
    const tag = el.tagName ?? ''
    const box = (k: string, fill?: unknown, rad?: unknown): WireNode => [k, Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), typeof fill === 'string' ? fill : undefined, typeof rad === 'number' ? rad : undefined]
    if (p.nativeID === 'shotik-mask' || p.shotikMask) return void out.push(box('m'))
    if (/Text$/.test(tag) && !/Input/.test(tag)) return void out.push(box('t', st.color))
    if (/Input/.test(tag)) return void out.push(box('n', st.backgroundColor, st.borderRadius))
    if (/Image/.test(tag)) return void out.push(box('i', undefined, st.borderRadius))
    const kind = fib && isHandler(fib, p) ? 'b' : /Scroll/.test(tag) ? 's' : 'v'
    if (kind !== 'v' || st.backgroundColor || st.borderWidth) out.push(box(kind, st.backgroundColor ?? st.borderColor, st.borderRadius))
    const kids = el.children
    if (kids) for (let i = 0; i < kids.length; i++) visit(kids[i])
  }
  visit(root)
  return out
}

// Replay walk (PROTOCOL.md 4.7): the host tree from the root, nodes intersecting the window grown by half a window on each
// side, keyed by base36 FNV-1a of kind + host index path (a list cell's view by its item index). Nodes inside a scroll
// view are in its content space (`in` = its key), so scrolling moves one offset instead of every node. Masked subtrees,
// secure inputs, inputs and web views are one box with nothing inside walked. Kinds come from the host fiber's type.
const MAX_REPLAY = 600
// Budget of one walk slice (ms): the check runs every few nodes, so a slice ends under 1 ms.
const SLICE = 0.8
const EMPTY: Record<string, unknown> = {}
const props = (f: Fiber | null | undefined): Record<string, unknown> => (f && typeof f.memoizedProps === 'object' && f.memoizedProps) || EMPTY
const styleOf = (s: unknown): Record<string, unknown> => (!s ? EMPTY : typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : ((StyleSheet.flatten(s as never) ?? EMPTY) as Record<string, unknown>))
const cellIndex = (f: Fiber | undefined): number => {
  for (let x = f?.return, i = 0; x && typeof x.type !== 'string' && i < 4; x = x.return, i++) {
    const p = props(x)
    if ('cellKey' in p && typeof p.index === 'number') return p.index
  }
  return -1
}

type Walked = { nodes: KeyedNode[]; scroll: ReplayScroll[] }
// Dirty-only captures: the hashes from treeHasher and the subtrees the last capture kept. A subtree wholly inside the
// window whose hash, path, scroll key and rect against its origin are unchanged reuses its nodes without being walked.
// Subtrees holding a scroll view are never kept (a scroll moves content without a re-render).
type Kept = { h: number; at: string; nodes: KeyedNode[] }
export type Keep = { hashes: Map<Fiber, number> | null; prev: WeakMap<object, Kept> | null }
export function replayWalk(root: HostEl | null, W: number, H: number): Walked | null {
  const w = replayWalker(root, W, H)
  if (!w) return null
  w.step(Infinity)
  return w.result()
}

// The same walk as a stepper: children go on a stack instead of the call stack, so a capture can stop between nodes.
export function replayWalker(root: HostEl | null, W: number, H: number, keep?: Keep): (Stepper<Walked> & { kept: WeakMap<object, Kept>; reused(): number }) | null {
  if (!root?.getBoundingClientRect || !root.children) return null
  const nodes: KeyedNode[] = []
  const scroll: ReplayScroll[] = []
  const stack: ([HostEl, string, number, number, string | null] | (() => void))[] = [[root, '0', 0, 0, null]]
  const kept = new WeakMap<object, Kept>()
  let reused = 0
  const x0 = -W / 2
  const x1 = W * 1.5
  const y0 = -H / 2
  const y1 = H * 1.5
  const visit = (el: HostEl, path: string, ox: number, oy: number, inKey: string | null): void => {
    if (nodes.length >= MAX_REPLAY) return
    const r = el.getBoundingClientRect?.()
    if (!r || r.width < 2 || r.height < 2 || r.y > y1 || r.y + r.height < y0 || r.x > x1 || r.x + r.width < x0) return
    const fib = el.__internalInstanceHandle
    const p = props(fib)
    if (fib && hidden(fib, p)) return
    const n0 = nodes.length
    const s0 = scroll.length
    const h = fib && keep?.hashes?.get(fib)
    const inside = r.x >= x0 && r.x + r.width <= x1 && r.y >= y0 && r.y + r.height <= y1
    const at = h && inside ? path + '|' + inKey + '|' + Math.round(r.x - ox) + ',' + Math.round(r.y - oy) + ',' + Math.round(r.width) + ',' + Math.round(r.height) : ''
    const c = at ? keep?.prev?.get(el) : undefined
    if (c && c.h === h && c.at === at) {
      for (let i = 0; i < c.nodes.length && nodes.length < MAX_REPLAY; i++) nodes.push(c.nodes[i])
      if (nodes.length - n0 === c.nodes.length) kept.set(el, c)
      reused += nodes.length - n0
      return
    }
    const tag = (typeof fib?.type === 'string' ? fib.type : '') || el.tagName || ''
    const st = styleOf(p.style)
    const push = (k: string, fill?: unknown, rad?: unknown): string => {
      const key = fnv(k + path).toString(36)
      const n: KeyedNode = [key, k, Math.round(r.x - ox), Math.round(r.y - oy), Math.round(r.width), Math.round(r.height)]
      const f = typeof fill === 'string' ? fill : null
      const rd = typeof rad === 'number' ? rad : null
      if (inKey) n.push(f, rd, inKey)
      else if (rd !== null) n.push(f, rd)
      else if (f !== null) n.push(f)
      nodes.push(n)
      return key
    }
    if (p.nativeID === 'shotik-mask' || p.shotikMask || p.secureTextEntry === true) return void push('m')
    if (/WebView/.test(tag)) return void push('w')
    if (/Input/.test(tag)) return void push('n', st.backgroundColor, st.borderRadius)
    if (/Text$|Paragraph/.test(tag)) return void push('t', st.color)
    if (/Image/.test(tag)) return void push('i', undefined, st.borderRadius)
    const sv = /ScrollView$/.test(tag)
    const kind = fib && isHandler(fib, p) ? 'b' : sv ? 's' : 'v'
    const key = kind !== 'v' || st.backgroundColor || st.borderWidth ? push(kind, st.backgroundColor ?? st.borderColor, st.borderRadius) : null
    const kids = el.children
    if (!kids) return
    let cx = ox
    let cy = oy
    let inner = inKey
    const cr = sv && key && kids.length ? kids[0].getBoundingClientRect?.() : null
    if (cr && key) {
      cx = cr.x
      cy = cr.y
      inner = key
      const s: ReplayScroll = { node: key, y: Math.round(r.y - cr.y) }
      const sx = Math.round(r.x - cr.x)
      if (sx) s.x = sx
      scroll.push(s)
    }
    if (at) stack.push(() => void (scroll.length === s0 && nodes.length > n0 && nodes.length < MAX_REPLAY && kept.set(el, { h: h as number, at, nodes: nodes.slice(n0) })))
    for (let i = kids.length - 1; i >= 0; i--) {
      const ci = cellIndex(kids[i].__internalInstanceHandle)
      stack.push([kids[i], path + '.' + (ci >= 0 ? 'r' + ci : i), cx, cy, inner])
    }
  }
  const step = (until: number): boolean => {
    for (let n = 1; stack.length; n++) {
      if (nodes.length >= MAX_REPLAY) stack.length = 0
      else {
        const j = stack.pop()!
        if (typeof j === 'function') j()
        else visit(...j)
      }
      if ((n & 3) === 0 && pnow() >= until) return !stack.length
    }
    return true
  }
  return { step, result: () => ({ nodes, scroll }), kept, reused: () => reused }
}

// Scroll containers (PROTOCOL.md 4.1 touch classes): the nearest host scroll view on the touch's axis, its offset from the
// layout (scroll view rect minus its content container's rect) or a VirtualizedList's metrics, and its element identity.
type ScrollRead = { off: number; len: number; vis: number }
const isHz = (f: Fiber, p: Record<string, unknown>) => p.horizontal === true || /Horizontal/.test(String(f.type))
function scrollHost(target: Fiber | null, hz: boolean): Fiber | null {
  for (let f = target, d = 0; f && d < 80; d++, f = f.return) if (typeof f.type === 'string' && /ScrollView$/.test(f.type) && isHz(f, props(f)) === hz) return f
  return null
}
function readScroll(f: Fiber, hz: boolean): ScrollRead | null {
  let c = f.child
  while (c && typeof c.type !== 'string') c = c.child
  const sr = rectOf(f)
  const cr = c ? rectOf(c) : null
  if (sr && cr) return hz ? { off: Math.round(sr.x - cr.x), len: Math.round(cr.width), vis: Math.round(sr.width) } : { off: Math.round(sr.y - cr.y), len: Math.round(cr.height), vis: Math.round(sr.height) }
  for (let a = f.return, i = 0; a && i < 6; a = a.return, i++) {
    const m = (a.stateNode as { _scrollMetrics?: { offset: number; visibleLength: number; contentLength: number } } | null)?._scrollMetrics
    if (m) return { off: Math.round(m.offset), len: Math.round(m.contentLength), vis: Math.round(m.visibleLength) }
  }
  return null
}
function containerOf(f: Fiber): { el: string; id: string } {
  let tid: string | undefined
  let nid: string | undefined
  const path: (number | string)[] = []
  const names: string[] = []
  for (let x: Fiber | null = f, d = 0; x && d < 80; d++, x = x.return) {
    const p = props(x)
    if (d < 6 && !tid && typeof p.testID === 'string') tid = p.testID
    if (d < 6 && !nid && typeof p.nativeID === 'string') nid = p.nativeID
    path.push('cellKey' in p && 'item' in p ? '*' : x.index)
    const name = nameOf(x.type)
    if (name && names.length < 2 && !GENERIC.test(name) && !/^VirtualizedList/.test(name)) names.push(name)
  }
  return { el: (names.reverse().join('>') || 'ScrollView') + (tid ? '#' + tid : ''), id: tid ?? nid ?? 'h' + hash(path.join('.')) }
}

// Root wrapper: one capture-phase touch listener for the whole app, capture-phase focus / blur / change for fields,
// the wireframe root and the UI-state fingerprint root.

interface RootProps {
  children?: ReactNode
}

type Ev = { target?: unknown; nativeEvent?: { text?: unknown }; _targetInst?: Fiber }
const fiberOf = (e: Ev): Fiber | null => (e._targetInst ?? (e.target as HostEl | undefined)?.__internalInstanceHandle ?? null) as Fiber | null
const pnow = () => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now()

type Pt = { pageX: number; pageY: number; identifier?: number }
type TouchNE = Pt & { touches?: Pt[]; changedTouches?: Pt[] }
type Touch = { x: number; y: number; t: number; max: number; n: number; ids: Set<unknown>; span0?: number; span?: number; cx0?: number; cy0?: number; cx?: number; cy?: number }
// Two pointers: the first reading is the pinch's start span and centroid, later ones its current span and centroid.
function pinchAt(s: Touch, ts: Pt[] | undefined): void {
  if (!ts || ts.length < 2) return
  const span = Math.hypot(ts[1].pageX - ts[0].pageX, ts[1].pageY - ts[0].pageY)
  const cx = (ts[0].pageX + ts[1].pageX) / 2
  const cy = (ts[0].pageY + ts[1].pageY) / 2
  if (s.span0 === undefined) (s.span0 = span), (s.cx0 = cx), (s.cy0 = cy)
  s.span = span
  s.cx = cx
  s.cy = cy
}

// The class instance's fiber may be the stale alternate; the current one is the side whose root is the FiberRoot's current.
function currentFiber(f: Fiber | null | undefined): Fiber | null {
  if (!f) return null
  let top = f
  while (top.return) top = top.return
  return (top.stateNode as { current?: Fiber } | null)?.current === top || !f.alternate ? f : f.alternate
}

export class ShotikAnalyticsRoot extends Component<RootProps> {
  private root: HostEl | null = null
  private start: Touch | null = null
  private capTimer: ReturnType<typeof setTimeout> | null = null
  private capAt = 0
  private capAgain = false
  private lastCap = 0
  private capGap = 1000
  private settling = new Map<unknown, ReturnType<typeof setTimeout>>()
  private lastOff = new Map<string, number>()
  private snapTimer: ReturnType<typeof setTimeout> | null = null
  private walkTimer: ReturnType<typeof setTimeout> | null = null
  private firstKick = 0
  private lastWalk = 0
  private gap = 1000
  private loud = false
  private focus: { target: unknown; id: string; el: string; secure: boolean; ts: number; screen?: string; edits: number; filled: boolean } | null = null
  private unsub: (() => void)[] = []
  private job = false
  private drops = 0
  private dead = false
  private kept: WeakMap<object, Kept> | null = null

  componentDidMount(): void {
    this.dead = false
    this.unsub.push(onScreen((s) => (this.endField(), this.queueSnapshot(s), this.kick(700), this.capture(600, true))), onAway(() => this.endField()))
    this.kick(700)
  }

  componentWillUnmount(): void {
    this.dead = true
    this.unsub.splice(0).forEach((f) => f())
    this.endField()
    if (this.snapTimer) clearTimeout(this.snapTimer)
    if (this.walkTimer) clearTimeout(this.walkTimer)
    if (this.capTimer) clearTimeout(this.capTimer)
    this.settling.forEach((t) => clearTimeout(t))
    this.settling.clear()
  }

  // Fingerprint walks: ms after the interaction, debounced up to 1 s after the first kick, at most one per gap (1 s, or
  // 1000 x the last walk's ms), postponed while a finger is down. quiet: only vertical scrolls since the last walk.
  private kick(ms: number, quiet = false): void {
    if (!client) return
    const now = Date.now()
    if (!quiet) this.loud = true
    if (this.walkTimer) clearTimeout(this.walkTimer)
    else this.firstKick = now
    const at = Math.max(Math.min(now + ms, this.firstKick + 1000), this.lastWalk + this.gap)
    this.walkTimer = setTimeout(this.walk, at - now)
  }

  private walk = () => {
    this.walkTimer = null
    if (!client) return
    if (this.start) return this.kick(300, !this.loud)
    const loud = this.loud
    this.loud = false
    const { width, height } = Dimensions.get('window')
    this.sliced(
      'fp',
      () => fingerprintWalker(this.fiber(), width, height),
      (fp, ms) => {
        this.lastWalk = Date.now()
        this.gap = Math.min(30_000, Math.max(1000, ms * 1000))
        if (client?.uiState(fp?.h ?? null, fp?.n ?? 0, !loud)) this.capture(0)
      },
      () => ((this.loud ||= loud), this.kick(300, !this.loud))
    )
  }

  private fiber(): Fiber | null {
    return currentFiber((this as unknown as { _reactInternals?: Fiber })._reactInternals)
  }

  // Time-sliced walks: at most one slice per frame (the next frame, then idle time), each stopping after SLICE ms and
  // measured as kind; a long last slice leaves done (the replay chunk) to a slice of its own. A finger down, or a React
  // commit between slices (a gesture, an animation, a new tree), drops the walk and retry schedules it again; after 3
  // drops in a row it runs through commits. done gets the walk's total ms.
  private sliced<T>(kind: 'walk' | 'fp', make: () => Stepper<T> | null, done: (t: T | null, ms: number) => void, retry: () => void): void {
    if (this.job) return retry()
    const g = globalThis as { requestAnimationFrame?: (f: () => void) => void; requestIdleCallback?: (f: () => void) => void }
    const frame = g.requestAnimationFrame ?? ((f: () => void) => setTimeout(f, 16))
    const idle = g.requestIdleCallback ?? ((f: () => void) => setTimeout(f, 0))
    let top = (this as unknown as { _reactInternals?: Fiber })._reactInternals ?? null
    while (top?.return) top = top.return
    const fr = (top?.stateNode ?? null) as { current?: unknown } | null
    const cur = fr?.current
    let s: Stepper<T> | null | undefined
    let fin = false
    let total = 0
    this.job = true
    const slice = () => {
      if (!client || this.dead) return void (this.job = false)
      if (!fin && (this.start || (fr && fr.current !== cur && this.drops < 3))) {
        this.job = false
        this.drops++
        return retry()
      }
      const t0 = pnow()
      if (!fin) {
        try {
          if (s === undefined) s = make()
          fin = !s || s.step(t0 + SLICE)
        } catch {
          s = null
          fin = true
        }
      }
      if (fin && (!s || pnow() - t0 < SLICE / 2)) {
        this.job = false
        this.drops = 0
        const out = s ? opt(() => s!.result()) ?? null : null
        opt(() => done(out, total + pnow() - t0))
      }
      const ms = pnow() - t0
      total += ms
      if (s) client.measure(kind, ms)
      if (this.job) frame(() => idle(slice))
    }
    frame(() => idle(slice))
  }

  // Replay captures (PROTOCOL.md 4.7): ms after the trigger, at most one per capGap (1 s, or 500 x the last capture's ms),
  // postponed while a finger is down. A screen change (key) reschedules to its own time; again: after a capture that
  // found changes, look once more 1 s after the interaction.
  private capture(ms: number, key = false, again = false): void {
    if (!client?.replayOn) return
    const now = Date.now()
    const at = Math.max(now + ms, this.lastCap + this.capGap)
    if (this.capTimer) {
      if (!key && this.capAt <= at) return void (this.capAgain ||= again)
      clearTimeout(this.capTimer)
    }
    this.capAt = at
    this.capAgain = again
    this.capTimer = setTimeout(this.snap, at - now)
  }

  private snap = () => {
    this.capTimer = null
    if (!client || !this.root) return
    if (this.start) return this.capture(300, false, this.capAgain)
    const again = this.capAgain
    this.capAgain = false
    const { width, height } = Dimensions.get('window')
    const root = this.root
    const make = (): Stepper<Walked | null> => {
      const hs = treeHasher(this.fiber())
      let w: ReturnType<typeof replayWalker> | undefined
      return {
        step: (until) => {
          if (hs && w === undefined && !hs.step(until)) return false
          if (w === undefined) w = replayWalker(root, width, height, { hashes: hs?.result() ?? null, prev: this.kept })
          return !w || w.step(until)
        },
        result: () => (w ? ((this.kept = w.kept), w.result()) : null)
      }
    }
    this.sliced(
      'walk',
      make,
      (w, ms) => {
        const made = !!w && !!client && client.replayFrame({ screen: client.currentScreen ?? '', w: Math.round(width), h: Math.round(height), ...w })
        this.lastCap = Date.now()
        if (!w) return
        this.capGap = Math.max(1000, ms * 500)
        if (made && again) this.capture(700)
      },
      () => this.capture(300, false, again || this.capAgain)
    )
  }

  private onFocus = (e: Ev) => {
    const f = client && fiberOf(e)
    const d = f && opt(() => describeTarget(f))
    if (!client || !f || !d?.input) return
    this.endField()
    const p = (typeof f.memoizedProps === 'object' && f.memoizedProps) || {}
    const v = [p.value, p.text, p.defaultValue].find((x) => typeof x === 'string')
    this.focus = { target: e.target, id: d.id, el: d.el, secure: d.secure, ts: Date.now(), screen: client.currentScreen, edits: 0, filled: !!v }
  }

  private onChange = (e: Ev) => {
    const f = this.focus
    if (!f || e.target !== f.target) return
    f.edits++
    const t = e.nativeEvent?.text
    if (typeof t === 'string') f.filled = t.length > 0
  }

  private onBlur = (e: Ev) => {
    if (this.focus && e.target === this.focus.target) this.endField()
  }

  private endField(): void {
    const f = this.focus
    this.focus = null
    if (f && client) client.field({ id: f.id, el: f.el, ts: f.ts, ms: Date.now() - f.ts, edits: f.secure ? undefined : f.edits, filled: f.filled, screen: f.screen })
  }

  private queueSnapshot(screen: string): void {
    if (!client?.wantsSnapshot(screen)) return
    if (this.snapTimer) clearTimeout(this.snapTimer)
    const idle = (globalThis as { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 0))
    this.snapTimer = setTimeout(() => {
      idle(() => {
        if (!client || client.currentScreen !== screen || !this.root) return
        const nodes = opt(() => wireframe(this.root!))
        if (!nodes?.length) return
        const { width, height } = Dimensions.get('window')
        client.snapshot({ screen, w: Math.round(width), h: Math.round(height), nodes })
      })
    }, 900)
  }

  // Touches (PROTOCOL.md 4.1 touch classes): first pointer down to last pointer up. Moves only track the farthest distance
  // and, with two pointers, their span and centroid; everything else happens at the end.
  private onStart = (e: GestureResponderEvent) => {
    const ne = e.nativeEvent as unknown as TouchNE
    const s = (this.start ??= { x: ne.pageX, y: ne.pageY, t: Date.now(), max: 0, n: 0, ids: new Set() })
    for (const c of ne.changedTouches ?? [ne]) s.ids.add(c.identifier)
    s.n = Math.max(s.n, s.ids.size, ne.touches?.length ?? 1)
    if (s.n > 1) pinchAt(s, ne.touches)
  }

  private onMove = (e: GestureResponderEvent) => {
    const s = this.start
    if (!s) return
    const ne = e.nativeEvent as unknown as TouchNE
    if (s.n > 1 || (ne.touches?.length ?? 1) > 1) return void ((s.n = Math.max(s.n, ne.touches?.length ?? 1)), pinchAt(s, ne.touches))
    const d = Math.hypot(ne.pageX - s.x, ne.pageY - s.y)
    if (d > s.max) s.max = d
  }

  private onCancel = (e: GestureResponderEvent) => this.onEnd(e, true)

  // A native scroll view or gesture that takes the touch over cancels it after a few points (touch slop), so a cancel that
  // moved > 3 pt can only be a scroll, read once it settles; a still one counts only as a long press.
  private onEnd = (e: GestureResponderEvent, cancel = false) => {
    const s = this.start
    if (!s) return
    const ne = e.nativeEvent as unknown as TouchNE
    for (const c of ne.changedTouches ?? [ne]) s.ids.delete(c.identifier)
    if (s.ids.size && ne.touches?.length !== 0) return
    this.start = null
    if (!client) return
    const t0 = pnow()
    const now = Date.now()
    const { pageX: x, pageY: y } = ne
    const dx = x - s.x
    const dy = y - s.y
    const moved = Math.max(s.max, Math.hypot(dx, dy))
    const ms = now - s.t
    const target = fiberOf(e as unknown as Ev)
    const still = moved <= (cancel ? 3 : 12)
    if (s.n > 1 || (still && ms > 500)) {
      if (cancel && s.n > 1) return
      const d = describeTarget(target)
      const sc = s.span0 && s.span ? s.span / s.span0 : 1
      client.gesture(s.n > 1 ? { k: 'pinch', dir: sc > 1 ? 'out' : 'in', dx: (s.cx ?? 0) - (s.cx0 ?? 0), dy: (s.cy ?? 0) - (s.cy0 ?? 0), ms, el: d.el, id: d.id, sc, ts: s.t } : { k: 'long', dx, dy, ms, el: d.el, id: d.id, ts: s.t })
      this.kick(400)
      this.capture(300, false, true)
    } else if (!still) {
      const hz = Math.abs(dx) > Math.abs(dy)
      if (!cancel) client.scroll(null, dy)
      this.kick(hz ? 600 : 800, !hz)
      const host = scrollHost(target, hz)
      if (host) this.settle(host, hz, now, client.currentScreen)
      else if (!cancel) {
        const d = describeTarget(target)
        client.gesture({ k: ms <= 300 && moved / Math.max(1, ms) >= 0.3 ? 'swipe' : 'pan', dir: hz ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up', dx, dy, ms, el: d.el, id: d.id, ts: s.t })
        this.capture(300, false, true)
      }
    } else if (!cancel) {
      const d = describeTarget(target)
      const { width, height } = Dimensions.get('window')
      client.tap({ el: d.el, id: d.id, label: d.label, x, y, nx: Math.round((x / width) * 1000), ny: Math.round((y / height) * 1000), dead: d.dead, input: d.input, masked: d.masked, ts: now })
      this.kick(400)
      this.capture(300, false, true)
    }
    client.measure('tap', pnow() - t0)
  }

  // A scrolled container: read 600 ms after the touch, then every 300 ms until two reads agree (at most 3 s). A new touch on
  // the same container restarts it.
  private settle(f: Fiber, hz: boolean, ts: number, screen: string | undefined, prev: ScrollRead | null = null, n = 0): void {
    const k = f.stateNode ?? f
    const old = this.settling.get(k)
    if (old) clearTimeout(old)
    this.settling.set(
      k,
      setTimeout(() => {
        this.settling.delete(k)
        if (!client || client.currentScreen !== screen) return
        const r = opt(() => readScroll(f, hz))
        if (!r) return
        if (!prev || (Math.abs(r.off - prev.off) >= 1 && n < 8)) return this.settle(f, hz, ts, screen, r, n + 1)
        if (!hz && r.len > 0) client.scroll(Math.min(1, (r.off + r.vis) / r.len), 0)
        const c = containerOf(f)
        const key = (screen ?? '') + '|' + c.id
        if (Math.abs(r.off - (this.lastOff.get(key) ?? 0)) < 1) return
        if (this.lastOff.size > 200) this.lastOff.clear()
        this.lastOff.set(key, r.off)
        const p = { ...props(f.return), ...props(f) }
        const snap = typeof p.snapToInterval === 'number' && p.snapToInterval > 0 ? p.snapToInterval : p.pagingEnabled === true ? r.vis : 0
        client.scrolled({ ...c, ...r, hz, pg: snap ? Math.round(r.off / snap) : undefined, ts, screen })
        this.capture(0)
      }, prev ? 300 : 600)
    )
  }

  render() {
    return createElement(
      View,
      {
        style: { flex: 1 },
        collapsable: false,
        ref: (r: unknown) => void (this.root = r as HostEl),
        onTouchStartCapture: this.onStart,
        onTouchMoveCapture: this.onMove,
        onTouchEndCapture: this.onEnd,
        onTouchCancelCapture: this.onCancel,
        onFocusCapture: this.onFocus,
        onBlurCapture: this.onBlur,
        onChangeCapture: this.onChange
      } as never,
      this.props.children
    )
  }
}

// Hides what's inside from tap labels and wireframes (one grey block).
export function ShotikMask({ children, style }: { children?: ReactNode; style?: unknown }) {
  return createElement(View, { nativeID: 'shotik-mask', style: style as never }, children)
}

// Screen listeners (wireframe trigger).
const screenSubs = new Set<(s: string) => void>()
function onScreen(fn: (s: string) => void): () => void {
  screenSubs.add(fn)
  return () => void screenSubs.delete(fn)
}

// Background listeners, run before the client closes the visit (an open field span ends first).
const awaySubs = new Set<() => void>()
function onAway(fn: () => void): () => void {
  awaySubs.add(fn)
  return () => void awaySubs.delete(fn)
}

function screen(name: string): void {
  if (!client || name === client.currentScreen) return
  const t0 = Date.now()
  client.screenView(name)
  for (const fn of screenSubs) fn(name)
  requestAnimationFrame(() => requestAnimationFrame(() => client?.screenReady(Date.now() - t0)))
}

// React Navigation state -> a route pattern like "(tabs)/index" or "day/[id]" (route names, never params).
type NavState = { index?: number; routes: { name: string; state?: NavState }[] }
const routePath = (s: NavState | undefined): string => {
  const parts: string[] = []
  while (s?.routes?.length) {
    const r = s.routes[s.index ?? s.routes.length - 1]
    parts.push(r.name)
    s = r.state
  }
  return parts.filter((p) => p !== '__root').join('/')
}

export interface NavigationRefLike {
  addListener(e: 'state', cb: (e: { data?: { state?: NavState } }) => void): () => void
  getRootState?(): NavState | undefined
  isReady?(): boolean
}

function trackNavigation(ref: NavigationRefLike): () => void {
  const now = () => {
    const p = routePath(ref.getRootState?.())
    if (p) screen(p)
  }
  if (ref.isReady?.()) now()
  const un = ref.addListener('state', (e) => {
    const p = routePath(e.data?.state ?? ref.getRootState?.())
    if (p) screen(p)
  })
  off.push(un)
  return un
}

// Expo Router: call once in the root layout.
let expoRouter: { useNavigationContainerRef?: () => NavigationRefLike } | null = null
try {
  expoRouter = require('expo-router')
} catch {}
export function useShotikExpoRouter(): void {
  const ref = expoRouter?.useNavigationContainerRef?.()
  useEffect(() => (ref ? trackNavigation(ref) : undefined), [ref])
}

export function useShotikScreen(name: string): void {
  useEffect(() => screen(name), [name])
}

// RevenueCat (react-native-purchases): wraps the purchase calls once for start / cancel / fail and the done of a purchase
// made through them; trial comes from the purchase result: an active entitlement for the bought product in its TRIAL
// period (an intro offer on the product isn't a started trial). addCustomerInfoUpdateListener adds store truth for
// everything else (renewals, trial conversions, RevenueCatUI paywalls) through core.entitled's per-product watermark.
// A product being bought through a wrapped call is left to that call; restorePurchases only moves the watermark.
type Fn = (...a: unknown[]) => Promise<unknown>
type Entitlement = { productIdentifier?: string; periodType?: string; isActive?: boolean; latestPurchaseDateMillis?: number; latestPurchaseDate?: string; originalPurchaseDateMillis?: number; originalPurchaseDate?: string }
type Info = { entitlements?: { active?: Record<string, Entitlement> } } | null | undefined
const base = (s: string) => s.split(':')[0]
const ms = (n?: number, s?: string) => (typeof n === 'number' && n > 0 ? n : s ? Date.parse(s) || 0 : 0)
const entitlementsOf = (info: Info): Entitled[] =>
  Object.values(info?.entitlements?.active ?? {})
    .filter((e) => e && e.isActive !== false && e.productIdentifier)
    .map((e) => ({ product: base(e.productIdentifier!), at: ms(e.latestPurchaseDateMillis, e.latestPurchaseDate), first: ms(e.originalPurchaseDateMillis, e.originalPurchaseDate) || undefined, trial: e.periodType === 'TRIAL' }))
const startedTrial = (r: unknown, product: string): boolean => {
  const res = r as { productIdentifier?: string; customerInfo?: Info } | null
  const pid = base(res?.productIdentifier ?? product)
  return entitlementsOf(res?.customerInfo).some((e) => e.trial && e.product === pid)
}
let storefront: string | undefined
const storefrontOf = async (P: Record<string, unknown>): Promise<string | undefined> => {
  if (storefront || typeof P.getStorefront !== 'function') return storefront
  try {
    const s = (await (P.getStorefront as Fn)()) as { countryCode?: string } | null | undefined
    return (storefront = typeof s?.countryCode === 'string' ? s.countryCode : undefined)
  } catch {
    return undefined
  }
}
const buying = new Set<string>()
let restoring = 0
function trackRevenueCat(P: Record<string, unknown>): void {
  for (const m of ['purchasePackage', 'purchaseStoreProduct', 'purchaseProduct', 'purchaseSubscriptionOption']) {
    const orig = P[m] as (Fn & { __shotik?: 1 }) | undefined
    if (typeof orig !== 'function' || orig.__shotik) continue
    const w: Fn & { __shotik?: 1 } = async (...a) => {
      const it = a[0] as { product?: Record<string, unknown>; identifier?: string; price?: number; currencyCode?: string } | string
      const prod = (typeof it === 'object' && (it.product ?? it)) || {}
      const info = { product: String((prod as { identifier?: string }).identifier ?? it ?? 'unknown'), price: (prod as { price?: number }).price, currency: (prod as { currencyCode?: string }).currencyCode, store: 'revenuecat', ps: (prod as { priceString?: string }).priceString, sf: await storefrontOf(P) }
      const pid = base(info.product)
      client?.purchase({ ...info, status: 'start' })
      client?.purchase({ ...info, status: 'shown' })
      buying.add(pid)
      try {
        const r = await orig.apply(P, a)
        const mine = opt(() => entitlementsOf((r as { customerInfo?: Info } | null)?.customerInfo).filter((e) => e.product === pid)) ?? []
        client?.purchase({ ...info, status: 'done', trial: opt(() => startedTrial(r, info.product)) ?? false, at: mine[0]?.at || undefined })
        client?.entitled(mine, true)
        return r
      } catch (e) {
        const err = e as { userCancelled?: boolean; code?: unknown; readableErrorCode?: string } | null
        const code = String(err?.readableErrorCode ?? err?.code ?? 'unknown')
        const pending = code === 'PAYMENT_PENDING_ERROR' || code === '20'
        client?.purchase({ ...info, status: err?.userCancelled ? 'cancel' : pending ? 'pending' : 'fail', code: err?.userCancelled || pending ? undefined : code })
        throw e
      } finally {
        buying.delete(pid)
      }
    }
    w.__shotik = 1
    P[m] = w
  }
  const restore = P.restorePurchases as (Fn & { __shotik?: 1 }) | undefined
  if (typeof restore === 'function' && !restore.__shotik) {
    const w: Fn & { __shotik?: 1 } = async (...a) => {
      restoring++
      try {
        const r = await restore.apply(P, a)
        client?.entitled(opt(() => entitlementsOf(r as Info)) ?? [], true)
        return r
      } finally {
        restoring--
      }
    }
    w.__shotik = 1
    P.restorePurchases = w
  }
  const add = P.addCustomerInfoUpdateListener as ((l: (i: Info) => void) => unknown) | undefined
  if (typeof add !== 'function' || P.__shotikListener) return
  const listener = (i: Info) => client?.entitled((opt(() => entitlementsOf(i)) ?? []).filter((e) => !buying.has(e.product)), restoring > 0)
  P.__shotikListener = listener
  add.call(P, listener)
  off.push(() => {
    ;(P.removeCustomerInfoUpdateListener as ((l: unknown) => unknown) | undefined)?.call(P, listener)
    delete P.__shotikListener
  })
}

function hookErrors(): void {
  const EU = (globalThis as { ErrorUtils?: { getGlobalHandler(): (e: unknown, f?: boolean) => void; setGlobalHandler(h: (e: unknown, f?: boolean) => void): void } }).ErrorUtils
  if (EU) {
    const prev = EU.getGlobalHandler()
    EU.setGlobalHandler((e, fatal) => {
      client?.error(e, !!fatal)
      prev(e, fatal)
    })
  }
  const H = (globalThis as { HermesInternal?: { enablePromiseRejectionTracker?: (o: unknown) => void } }).HermesInternal
  if (!(globalThis as { __DEV__?: boolean }).__DEV__) H?.enablePromiseRejectionTracker?.({ allRejections: true, onUnhandled: (_: number, r: unknown) => client?.error(r) })
}

// Only 'background' closes the visit. iOS 'inactive' (the App Store purchase sheet, Control Center, the app switcher
// peek) keeps the screen open, so a paywall visit isn't split by its own purchase sheet.
function hookAppState(): void {
  let away = false
  const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
    if (next === 'background' && !away) {
      away = true
      stalls(false)
      for (const fn of awaySubs) fn()
      client?.background()
    } else if (next === 'active' && away) {
      away = false
      client?.foreground()
      stalls(true)
    }
  })
  off.push(() => sub.remove())
}

// Network: fetch and XMLHttpRequest are wrapped once. Every request start counts as a response to the newest tap;
// only failures and slow calls become events (core.net). Requests to the Shotik server are skipped. React Native's fetch
// runs on XMLHttpRequest, so an XHR opened inside a wrapped fetch call is left to the fetch wrapper.
let inFetch = false
type Xhr = XMLHttpRequest & { __shotik?: { m: string; url: string } | null }
function hookNet(base: string | null): void {
  const g = globalThis as { fetch?: typeof fetch & { __shotik?: 1 }; XMLHttpRequest?: { prototype: Xhr } }
  const F = g.fetch
  if (F && !F.__shotik) {
    const w = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === 'string' ? input : ((input as { url?: string }).url ?? String(input))
      if (!client || (base && url.startsWith(base))) return F.call(globalThis, input, init)
      const m = init?.method ?? (input as { method?: string }).method ?? 'GET'
      const t0 = Date.now()
      client.netStart()
      inFetch = true
      let p: Promise<Response>
      try {
        p = F.call(globalThis, input, init)
      } finally {
        inFetch = false
      }
      return p.then(
        (r) => (client?.net(m, url, r.status, Date.now() - t0), r),
        (e) => {
          if ((e as { name?: string })?.name !== 'AbortError') client?.net(m, url, 0, Date.now() - t0)
          throw e
        }
      )
    }) as typeof fetch & { __shotik?: 1 }
    w.__shotik = 1
    g.fetch = w
    off.push(() => void (g.fetch === w && (g.fetch = F)))
  }
  const X = g.XMLHttpRequest?.prototype
  if (X && !(X.open as { __shotik?: 1 }).__shotik) {
    const { open, send } = X
    const o = function (this: Xhr, m: string, url: string | URL, ...rest: unknown[]) {
      const u = String(url)
      this.__shotik = inFetch || !client || (base && u.startsWith(base)) ? null : { m, url: u }
      return (open as (...a: unknown[]) => void).call(this, m, url, ...rest)
    }
    const s = function (this: Xhr, body?: Document | XMLHttpRequestBodyInit | null) {
      const r = this.__shotik
      if (r && client) {
        const t0 = Date.now()
        let aborted = false
        client.netStart()
        this.addEventListener('abort', () => (aborted = true))
        this.addEventListener('loadend', () => aborted || client?.net(r.m, r.url, this.status, Date.now() - t0))
      }
      return send.call(this, body)
    }
    Object.assign(o, { __shotik: 1 })
    X.open = o as Xhr['open']
    X.send = s
    off.push(() => {
      if (X.open === o) X.open = open
      if (X.send === s) X.send = send
    })
  }
}

let stallTimer: ReturnType<typeof setInterval> | null = null
function stalls(on: boolean): void {
  if (stallTimer) clearInterval(stallTimer)
  stallTimer = null
  if (!on) return
  let last = Date.now()
  stallTimer = setInterval(() => {
    const now = Date.now()
    const drift = now - last - 500
    last = now
    if (drift > 300 && drift < 60_000) client?.stall(drift)
  }, 500)
}

export type ShotikAnalyticsConfig = Omit<AnalyticsConfig, 'storage' | 'device'> & { storage?: Storage }

export const ShotikAnalytics = {
  init(cfg: ShotikAnalyticsConfig): Analytics {
    if (client) return client
    labelMode = cfg.labels ?? 'a11y'
    client = new Analytics({ ...cfg, storage: cfg.storage ?? storage(), device, wifi: cfg.wifi ?? wifi })
    registerAnalytics(client)
    hookErrors()
    hookAppState()
    hookNet(client.server)
    // Dev builds only: <scheme>://…?shotik-analytics=new-user starts a fresh install identity (test runs on one device).
    if ((globalThis as { __DEV__?: boolean }).__DEV__) {
      const sub = Linking.addEventListener('url', ({ url }: { url: string }) => {
        if (url.includes('shotik-analytics=new-user')) void client?.reset()
      })
      off.push(() => sub.remove())
    }
    client.foreground()
    stalls(true)
    return client
  },
  get client(): Analytics | null {
    return client
  },
  track: (name: string, props?: Record<string, unknown>) => client?.track(name, props),
  screen,
  identify: (userId: string | null, traits?: Record<string, unknown>) => client?.identify(userId, traits),
  purchase: (p: Parameters<Analytics['purchase']>[0]) => client?.purchase(p),
  sheet: (p: Parameters<Analytics['sheet']>[0]) => client?.sheet(p),
  setConsent: (c: Consent) => client?.setConsent(c),
  optOut: () => client?.optOut(),
  optIn: () => client?.optIn(),
  reset: () => client?.reset(),
  forget: () => client?.forget() ?? Promise.resolve(false),
  flush: () => client?.flush(),
  sendTestEvent: () => client?.sendTestEvent() ?? Promise.resolve(),
  trackNavigation,
  trackRevenueCat,
  stop(): void {
    stalls(false)
    off.splice(0).forEach((f) => f())
    client?.stop()
    client = null
    registerAnalytics(null)
    labelMode = 'a11y'
  }
}
