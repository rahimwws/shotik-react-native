// Small building blocks: Pikaicons glyphs (drawn with react-native-svg when the app has it, else plain View stand-ins),
// the typing dots, the floating launcher, motion tokens and the optional photo / screenshot / svg peers.

import { useEffect, useRef, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import { AccessibilityInfo, Animated, Easing, I18nManager, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import type { StyleProp, TextStyle, ViewStyle } from 'react-native'
import type { LocalAttachment } from './client'
import type { Copy, Resolved } from './theme'
import { fill } from './theme'

// Motion tokens. Sheet: iOS-sheet spring (refs/REFS.md "Sheet"); bubble in: 170 ms, y 4 -> 0 (0e8776a2);
// chips: 200 ms, 40 ms stagger (00e8aade); dots: 900 ms loop, 150 ms apart (f35c684d).
export const motion = {
  sheet: { damping: 30, stiffness: 320, mass: 1 },
  bubble: { duration: 170, easing: Easing.bezier(0.25, 0.1, 0.25, 1) },
  chips: { duration: 200, stagger: 40 },
  dots: { period: 900, gap: 150 },
  reveal: { duration: 200, y: 6 }
}

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false)
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled?.().then(setReduce, () => {})
    const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', setReduce)
    return () => sub?.remove()
  }, [])
  return reduce
}

export const font = (c: Resolved, bold?: boolean): TextStyle => (bold ? { fontFamily: c.fontBold ?? c.font, fontWeight: c.fontBold ? undefined : '600' } : { fontFamily: c.font })

export function T({ c, bold, style, ...p }: { c: Resolved; bold?: boolean; style?: StyleProp<TextStyle>; children?: ReactNode; numberOfLines?: number; accessibilityRole?: 'header' | 'text' }) {
  return <Text {...p} maxFontSizeMultiplier={2} style={[{ color: c.text }, font(c, bold), style]} />
}

const flip = I18nManager.isRTL ? [{ scaleX: -1 }] : []

// Pikaicons free pack (@pikaicons/core-free 0.1.0, MIT, stroke style), 24x24 paths; names in REFS.md, notice in LICENSE.
const icons = {
  back: ['M15 18a30.6 30.6 0 0 1-5.817-5.49.8.8 0 0 1 0-1.02A30.6 30.6 0 0 1 15 6'],
  close: ['m6 18 6-6m0 0 6-6m-6 6L6 6m6 6 6 6'],
  send: ['M6 9.83a30.2 30.2 0 0 1 5.406-5.62A.95.95 0 0 1 12 4m6 5.83a30.2 30.2 0 0 0-5.406-5.62A.95.95 0 0 0 12 4m0 0v16'],
  attach: ['M12 19v-7m0 0V5m0 7H5m7 0h7'],
  clock: ['M12 8v4.816a.5.5 0 0 0 .231.422L15 15m6.15-3a9.15 9.15 0 1 1-18.3 0 9.15 9.15 0 0 1 18.3 0Z'],
  forward: ['M9 18a30.6 30.6 0 0 0 5.817-5.49.8.8 0 0 0 0-1.02A30.6 30.6 0 0 0 9 6'],
  tick: ['m8.5 12.513 2.341 2.338A15 15 0 0 1 15.4 9.915l.101-.069M21.15 12a9.15 9.15 0 1 1-18.3 0 9.15 9.15 0 0 1 18.3 0Z'],
  trash: ['m16 6-1.106-2.211a3.236 3.236 0 0 0-5.788 0L8 6M4 6h16M6 6h12v9c0 1.864 0 2.796-.305 3.53a4 4 0 0 1-2.164 2.165C14.796 21 13.864 21 12 21s-2.796 0-3.53-.305a4 4 0 0 1-2.166-2.164C6 17.796 6 16.864 6 15z'],
  alert: ['M12 12.624v-4M12 16zm9-4a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z'],
  thumbUp: ['m15.162 7.17.047-.123a7 7 0 0 0 .157-.426 3 3 0 0 0-.602-2.846 7 7 0 0 0-.315-.325 3 3 0 0 0-.184-.176 1 1 0 0 0-1.382.123c-.035.04-.073.095-.15.205L9.721 7.928c-.64.919-.959 1.378-1.185 1.878-.202.443-.348.91-.436 1.389-.1.54-.1 1.1-.1 2.218v1.788c0 1.68 0 2.52.327 3.162a3 3 0 0 0 1.311 1.31c.642.328 1.482.328 3.162.328h3.509c1.467 0 2.2 0 2.792-.27a3 3 0 0 0 1.276-1.098c.354-.546.462-1.271.68-2.722l.53-3.555c.143-.95.214-1.425.072-1.794a1.5 1.5 0 0 0-.66-.766c-.344-.195-.825-.195-1.785-.195h-2.386c-.372 0-.557 0-.694-.026a1.5 1.5 0 0 1-1.199-1.748c.026-.137.093-.31.226-.657Z', 'M3 11.5a2.5 2.5 0 0 1 5 0v6a2.5 2.5 0 1 1-5 0z'],
  thumbDown: ['M16 11.064V12.5a2.5 2.5 0 0 0 5 0v-6a2.5 2.5 0 0 0-5 0v1.768m0 2.796c-.002.813-.015 1.285-.1 1.742a6 6 0 0 1-.436 1.389c-.226.5-.546.959-1.185 1.878l-3.012 4.326c-.077.11-.115.164-.15.205a1 1 0 0 1-1.382.123 3 3 0 0 1-.184-.176c-.164-.164-.245-.245-.315-.326a3 3 0 0 1-.602-2.845c.032-.102.073-.21.157-.426l.048-.124c.133-.346.2-.52.226-.656a1.5 1.5 0 0 0-1.199-1.748c-.137-.026-.322-.026-.694-.026H4.786c-.96 0-1.44 0-1.785-.195a1.5 1.5 0 0 1-.66-.766c-.142-.37-.07-.844.071-1.794l.532-3.555c.217-1.451.325-2.177.679-2.722A3 3 0 0 1 4.899 4.27C5.49 4 6.224 4 7.69 4h3.51c1.68 0 2.52 0 3.162.327a3 3 0 0 1 1.311 1.311c.29.57.323 1.297.327 2.63m0 2.796V8.268'],
  chat: ['M8 10h8m-8 4h4m9-2a9 9 0 0 1-10.272 8.91c-1.203-.17-1.805-.255-1.964-.267-.257-.02-.165-.016-.423-.014-.159 0-.34.014-.702.04l-2.153.153c-.857.062-1.286.092-1.607-.06a1.35 1.35 0 0 1-.641-.641c-.152-.32-.122-.75-.06-1.607l.153-2.153c.026-.362.04-.543.04-.702.002-.258.006-.166-.014-.423-.012-.159-.098-.76-.268-1.964A9 9 0 1 1 21 12Z'],
}

// Stroke scaled so every glyph renders about 1.7 pt wide whatever its size.
function hi(name: keyof typeof icons, color: string, size: number, style?: StyleProp<ViewStyle>) {
  const s = attachPeers().svg
  if (!s) return null
  return (
    <s.Svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={style}>
      {icons[name].map((d) => (
        <s.Path key={d} d={d} stroke={color} strokeWidth={(1.7 * 24) / size} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </s.Svg>
  )
}

export function Chevron({ color }: { color: string }) {
  return hi('back', color, 22, { transform: flip }) ?? (
    <View style={[g.box, { transform: flip }]}>
      <View style={[g.chev, { borderColor: color }]} />
    </View>
  )
}

export function Cross({ color, size = 12 }: { color: string; size?: number }) {
  return hi('close', color, Math.round((size * 24) / 14)) ?? (
    <View style={[g.box, { width: size, height: size }]}>
      <View style={[g.bar, { width: size * 1.2, backgroundColor: color, transform: [{ rotate: '45deg' }] }]} />
      <View style={[g.bar, { width: size * 1.2, backgroundColor: color, transform: [{ rotate: '-45deg' }] }]} />
    </View>
  )
}

export function Plus({ color }: { color: string }) {
  return hi('attach', color, 20) ?? (
    <View style={g.box}>
      <View style={[g.bar, { width: 14, backgroundColor: color }]} />
      <View style={[g.bar, { width: 14, backgroundColor: color, transform: [{ rotate: '90deg' }] }]} />
    </View>
  )
}

export function ArrowUp({ color }: { color: string }) {
  return hi('send', color, 18) ?? (
    <View style={g.box}>
      <View style={[g.bar, { width: 12, backgroundColor: color, transform: [{ rotate: '90deg' }, { translateX: 1 }] }]} />
      <View style={[g.up, { borderColor: color }]} />
    </View>
  )
}

export function Clock({ color, size = 12 }: { color: string; size?: number }) {
  return hi('clock', color, size) ?? (
    <View style={[g.clock, { borderColor: color }]}>
      <View style={[g.hand, { backgroundColor: color }]} />
    </View>
  )
}

export function Forward({ color }: { color: string }) {
  return hi('forward', color, 18, { transform: flip }) ?? (
    <View style={[g.box, { transform: [{ scaleX: -1 }, ...flip] }]}>
      <View style={[g.chev, { borderColor: color, width: 7, height: 7 }]} />
    </View>
  )
}

export function Tick({ color, size = 14 }: { color: string; size?: number }) {
  return hi('tick', color, size) ?? <View style={[g.tick, { borderColor: color }]} />
}

export function Alert({ color, size = 14 }: { color: string; size?: number }) {
  return hi('alert', color, size) ?? (
    <View style={[g.clock, { borderColor: color, width: size - 2, height: size - 2, borderRadius: size / 2 }]}>
      <View style={[g.hand, { backgroundColor: color }]} />
    </View>
  )
}

export function Trash({ color, size = 24 }: { color: string; size?: number }) {
  return hi('trash', color, size) ?? <View style={[g.trash, { borderColor: color }]} />
}

// Without react-native-svg the Yes / No label carries the meaning on its own.
export function Thumb({ up, color }: { up: boolean; color: string }) {
  return hi(up ? 'thumbUp' : 'thumbDown', color, 16)
}

// Pending action: a short bar sliding in a track (dee68144 "loads then lands on a check"), native driver; Reduce Motion: static.
export function LoadingBar({ color, reduce }: { color: string; reduce: boolean }) {
  const v = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (reduce) return
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: motion.dots.period, easing: Easing.inOut(Easing.ease), useNativeDriver: true }))
    loop.start()
    return () => loop.stop()
  }, [reduce, v])
  const translateX = v.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 10, 0] })
  return (
    <View style={[g.track, { backgroundColor: color + '33' }]}>
      <Animated.View style={[g.bar6, { backgroundColor: color, opacity: reduce ? 0.6 : 1, transform: [{ translateX: reduce ? 5 : translateX }] }]} />
    </View>
  )
}

// Fade + y 6 -> 0 for things that appear in place (consent line, rating, chip); Reduce Motion: fade only.
export function Reveal({ reduce, style, children }: { reduce: boolean; style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  const v = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: motion.reveal.duration, easing: motion.bubble.easing, useNativeDriver: true }).start()
  }, [v])
  const y = reduce ? 0 : v.interpolate({ inputRange: [0, 1], outputRange: [motion.reveal.y, 0] })
  return <Animated.View style={[style, { opacity: v, transform: [{ translateY: y }] }]}>{children}</Animated.View>
}

// Non-modal help chip after friction (77f37af3 feedback pill + d2671762 toast close): text opens support, x is "Not now".
export function FrictionChip({ c, t, reduce, onOpen, onClose, style }: { c: Resolved; t: Copy; reduce: boolean; onOpen: () => void; onClose: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <View pointerEvents="box-none" style={[g.chipWrap, style]}>
      <Reveal reduce={reduce} style={[g.chip, { backgroundColor: c.bg, borderColor: c.line }]}>
        <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={t.friction} style={g.chipText}>
          <T c={c} style={g.chipLabel} numberOfLines={1}>{t.friction}</T>
        </Pressable>
        <Pressable onPress={onClose} hitSlop={6} accessibilityRole="button" accessibilityLabel={t.frictionClose} style={g.chipX}>
          <Cross color={c.sub} size={9} />
        </Pressable>
      </Reveal>
    </View>
  )
}

export function Avatar({ c, label, size = 28 }: { c: Resolved; label: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' }}>
      <Text allowFontScaling={false} style={[font(c, true), { color: c.onAccent, fontSize: size * 0.42 }]}>{label.slice(0, 1).toUpperCase()}</Text>
    </View>
  )
}

// Three dots fading in a wave (f35c684d "Running command" pill dots), native driver.
export function Dots({ color, reduce }: { color: string; reduce: boolean }) {
  const v = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (reduce) return
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: motion.dots.period, easing: Easing.linear, useNativeDriver: true }))
    loop.start()
    return () => loop.stop()
  }, [reduce, v])
  const p = motion.dots.gap / motion.dots.period
  return (
    <View style={g.dots}>
      {[0, 1, 2].map((i) => {
        const s = i * p
        const opacity = reduce ? 0.6 : v.interpolate({ inputRange: [0, s, s + 0.2, s + 0.45, 1], outputRange: [0.3, 0.3, 1, 0.3, 0.3] })
        return <Animated.View key={i} style={[g.dot, { backgroundColor: color, opacity }]} />
      })}
    </View>
  )
}

// Floating launcher: accent circle with a chat glyph, unread count badge at the top end.
export function Launcher({ c, t, unread, onPress, style }: { c: Resolved; t: Copy; unread: number; onPress: () => void; style?: StyleProp<ViewStyle> }) {
  const scale = useRef(new Animated.Value(1)).current
  const to = (v: number) => Animated.spring(scale, { toValue: v, useNativeDriver: true, damping: 15, stiffness: 400 }).start()
  return (
    <Animated.View style={[g.launcher, { transform: [{ scale }] }, style]}>
      <Pressable
        onPress={onPress}
        onPressIn={() => to(0.92)}
        onPressOut={() => to(1)}
        accessibilityRole="button"
        accessibilityLabel={t.open}
        accessibilityValue={unread ? { text: fill(t.unreadN, { n: unread }) } : undefined}
        style={[g.fab, { backgroundColor: c.accent }]}
      >
        {hi('chat', c.onAccent, 26) ?? (
          <>
            <View style={[g.glyph, { backgroundColor: c.onAccent }]}>
              {[0, 1, 2].map((i) => (
                <View key={i} style={[g.gdot, { backgroundColor: c.accent }]} />
              ))}
            </View>
            <View style={[g.tail, { borderTopColor: c.onAccent }]} />
          </>
        )}
      </Pressable>
      {unread > 0 ? (
        <View pointerEvents="none" style={[g.badge, { backgroundColor: c.danger, borderColor: c.bg }]}>
          <Text allowFontScaling={false} style={g.badgeText}>{unread > 99 ? '99+' : unread}</Text>
        </View>
      ) : null}
    </Animated.View>
  )
}

// Optional peers, detected at runtime: the attach button only shows what the app has installed.
type Picker = { launchImageLibraryAsync(o: object): Promise<{ canceled?: boolean; assets?: { uri: string; width?: number; height?: number; mimeType?: string; fileName?: string | null }[] | null }>; MediaTypeOptions?: { Images?: unknown }; MediaType?: unknown }
type Shot = { captureScreen(o: object): Promise<string> }
type SvgLib = { Svg: ComponentType<Record<string, unknown> & { children?: ReactNode }>; Path: ComponentType<Record<string, unknown>> }
// Each require sits directly in its own try block: that is what makes Metro treat it as optional, so an app without
// the package still bundles.
function picker(): Picker | null {
  try {
    const m = require('expo-image-picker') as Picker
    return typeof m?.launchImageLibraryAsync === 'function' ? m : null
  } catch {
    return null
  }
}
function shot(): Shot | null {
  try {
    const m = require('react-native-view-shot') as Shot
    return typeof m?.captureScreen === 'function' ? m : null
  } catch {
    return null
  }
}
function svg(): SvgLib | null {
  try {
    const m = require('react-native-svg') as { default?: SvgLib['Svg']; Svg?: SvgLib['Svg']; Path?: SvgLib['Path'] }
    const Svg = m?.Svg ?? m?.default
    return Svg && m.Path ? { Svg, Path: m.Path } : null
  } catch {
    return null
  }
}
let peers: { picker: Picker | null; shot: Shot | null; svg: SvgLib | null } | null = null
export function attachPeers() {
  peers ??= { picker: picker(), shot: shot(), svg: svg() }
  return peers
}

export async function pickPhoto(): Promise<LocalAttachment | null> {
  const m = attachPeers().picker
  if (!m) return null
  const r = await m.launchImageLibraryAsync({ mediaTypes: m.MediaType ? ['images'] : m.MediaTypeOptions?.Images, quality: 0.7, exif: false })
  const a = r.canceled ? null : r.assets?.[0]
  return a ? { uri: a.uri, width: a.width, height: a.height, type: a.mimeType ?? 'image/jpeg', name: a.fileName ?? undefined } : null
}

export async function captureScreen(): Promise<LocalAttachment | null> {
  const m = attachPeers().shot
  if (!m) return null
  const uri = await m.captureScreen({ format: 'jpg', quality: 0.8, result: 'tmpfile' })
  return { uri: uri.startsWith('/') ? 'file://' + uri : uri, type: 'image/jpeg', name: 'screenshot.jpg' }
}

const g = StyleSheet.create({
  box: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
  chev: { width: 10, height: 10, borderStartWidth: 2, borderBottomWidth: 2, borderRadius: 1, transform: [{ rotate: '45deg' }], marginStart: 4 },
  bar: { position: 'absolute', height: 2, borderRadius: 1 },
  up: { position: 'absolute', top: 2, width: 8, height: 8, borderStartWidth: 2, borderTopWidth: 2, borderRadius: 1, transform: [{ rotate: '45deg' }] },
  clock: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.2, alignItems: 'center' },
  hand: { width: 1.2, height: 3.5, marginTop: 1 },
  dots: { flexDirection: 'row', gap: 4, paddingVertical: 4 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  launcher: { position: 'absolute', end: 20, bottom: Platform.OS === 'ios' ? 40 : 24 },
  fab: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 6 },
  glyph: { width: 24, height: 18, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, marginTop: -2 },
  gdot: { width: 3.5, height: 3.5, borderRadius: 2 },
  tail: { width: 0, height: 0, borderStartWidth: 5, borderEndWidth: 0, borderTopWidth: 5, borderStartColor: 'transparent', borderEndColor: 'transparent', marginStart: -10, marginTop: -1 },
  badge: { position: 'absolute', top: -4, end: -4, minWidth: 22, height: 22, borderRadius: 11, borderWidth: 2, paddingHorizontal: 5, alignItems: 'center', justifyContent: 'center' },
  badgeText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  tick: { width: 10, height: 6, borderStartWidth: 1.7, borderBottomWidth: 1.7, transform: [{ rotate: '-45deg' }], marginTop: -2 },
  track: { width: 16, height: 3, borderRadius: 1.5, overflow: 'hidden' },
  trash: { width: 14, height: 16, borderWidth: 1.7, borderTopWidth: 3, borderRadius: 2 },
  bar6: { width: 6, height: 3, borderRadius: 1.5 },
  chipWrap: { position: 'absolute', start: 16, end: 16, bottom: Platform.OS === 'ios' ? 40 : 24, alignItems: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44, maxWidth: '100%', borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, paddingStart: 14, paddingEnd: 6, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  chipText: { flexShrink: 1, justifyContent: 'center', minHeight: 44 },
  chipLabel: { fontSize: 15, lineHeight: 20, flexShrink: 1 },
  chipX: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', marginStart: 4 }
})
