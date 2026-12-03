// The chat sheet: a bottom sheet (drag handle, spring open and close, keyboard-avoiding) holding the conversation list
// or one thread with receipts, typing, quick replies, action buttons, the handoff to a person, attachments, the offline
// queue, the AI consent line and the rating; plus the Subscription screens with the honest cancel and refund (§3.10).
// Every visual and motion decision is logged in REFS.md.

import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  AccessibilityInfo, ActionSheetIOS, Animated, Dimensions, FlatList, Image, Keyboard, LayoutAnimation, Modal, PanResponder, Platform, Pressable,
  ScrollView, StatusBar, StyleSheet, TextInput, View, useWindowDimensions
} from 'react-native'
import type { KeyboardEvent } from 'react-native'
import type { ActionKind, ActionResult, Conversation, LocalAttachment, Message, Receipt, SupportAction } from './client'
import { actionsOf, attachmentsOf, receiptOf } from './client'
import { cancelReasons, canCancel, csatPrompt, runState, startFlow, stepFlow, storeName, subscriptionSummary } from './flow'
import type { CancelFlow, FlowEvent, RunState } from './flow'
import { Alert, ArrowUp, Avatar, Chevron, Clock, Cross, Dots, Forward, LoadingBar, Plus, Reveal, T, Thumb, Tick, Trash, attachPeers, captureScreen, font, motion, pickPhoto, useReduceMotion } from './parts'
import type { SupportApi } from './react'
import type { Copy, Resolved } from './theme'
import { fill } from './theme'

export interface SheetProps {
  s: SupportApi
  c: Resolved
  t: Copy
  title: string
  team: string
  quickReplies: string[]
  // 'inline' renders the panel at the parent's size, without Modal, backdrop, drag or open animation.
  presentation?: 'modal' | 'inline'
  appName?: string
}

type Run = (key: string, fn: () => Promise<ActionResult>) => void

// A host preview may hand in an older api without canRun; nothing then claims it can run.
const can = (s: SupportApi, kind: ActionKind, value?: string) => s.canRun?.(kind, value) ?? false

// Who answers, AI and team alike: "<name> · <App> Support", or the team alone; the teamName prop until the config loads.
const answerer = (s: SupportApi, team: string) => {
  const id = s.widget?.identity
  return id ? (id.name ? id.name + ' · ' + id.team : id.team) : team
}

function insets(): { top: number; bottom: number } {
  try {
    const m = require('react-native-safe-area-context')?.initialWindowMetrics?.insets
    if (m) return { top: m.top, bottom: m.bottom }
  } catch {}
  return Platform.OS === 'ios' ? { top: 50, bottom: 20 } : { top: StatusBar.currentHeight ?? 24, bottom: 0 }
}

const day = (at: number) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })

const clock = (at: number) => {
  const d = new Date(at)
  return new Date().toDateString() === d.toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

export function Sheet({ s, c, t, title, team, quickReplies, presentation = 'modal', appName }: SheetProps) {
  const inline = presentation === 'inline'
  const { height } = useWindowDimensions()
  const inset = useMemo(insets, [])
  const H = Math.round(height - inset.top - 10)
  const reduce = useReduceMotion()
  const [shown, setShown] = useState(false)
  const y = useRef(new Animated.Value(H)).current
  const fade = useRef(new Animated.Value(0)).current
  const [composing, setComposing] = useState(false)
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<LocalAttachment[]>([])
  const [flow, setFlow] = useState<CancelFlow>(startFlow)
  const [runs, setRuns] = useState<Record<string, RunState>>({})
  const [erase, setErase] = useState<ErasePhase | null>(null)

  const run: Run = (key, fn) => {
    if (runs[key] === 'pending') return
    setRuns((p) => ({ ...p, [key]: 'pending' }))
    fn()
      .catch((): ActionResult => 'failed')
      .then((r) =>
        setRuns((p) => {
          const next = { ...p }
          const state = runState(r)
          if (state) next[key] = state
          else delete next[key]
          return next
        })
      )
  }
  const store = (kind: ActionKind, label: string) => run('sub.' + kind, () => s.runAction({ id: 'widget.' + kind, kind, label }))
  const go = (e: FlowEvent) => {
    const step = stepFlow(flow, e, s.widget?.offers ?? {})
    for (const [kind, data] of step.track) s.track(kind, data)
    setFlow(step.flow)
    if (step.run === 'offer' && flow.reason && flow.offer) {
      s.askForOffer(flow.reason)
      setDraft(fill(t.offerDraft, { label: flow.offer.label }))
      setComposing(true)
    } else if (step.run === 'manage_subscription') store('manage_subscription', t.manage)
    else if (step.run === 'request_refund') store('request_refund', t.refund)
  }
  const chat = () => {
    setFlow(startFlow)
    s.select(null)
    setComposing(true)
  }
  // Delete my data (§3.13): the client wipes the device first, so everything this sheet holds goes with it.
  const deleteAll = () => {
    setErase('working')
    Promise.resolve(s.deleteMyData?.() ?? 'done')
      .catch((): 'pending' => 'pending')
      .then((r) => {
        setDraft('')
        setPending(() => [])
        setComposing(false)
        setFlow(startFlow)
        setRuns({})
        setErase(r)
      })
  }

  const animate = (open: boolean, done?: () => void) => {
    const slide = reduce
      ? Animated.timing(y, { toValue: open ? 0 : H, duration: 0, useNativeDriver: true })
      : Animated.spring(y, { toValue: open ? 0 : H, useNativeDriver: true, ...motion.sheet, overshootClamping: !open, restDisplacementThreshold: 0.5, restSpeedThreshold: 0.5 })
    Animated.parallel([Animated.timing(fade, { toValue: open ? 1 : 0, duration: open ? 260 : 200, useNativeDriver: true }), slide]).start(({ finished }) => finished && done?.())
  }

  useEffect(() => {
    if (inline) return
    if (s.visible) {
      setShown(true)
      y.setValue(H)
      requestAnimationFrame(() => animate(true))
    } else if (shown) {
      Keyboard.dismiss()
      setFlow(startFlow)
      setErase((e) => (e === 'working' ? e : null))
      animate(false, () => setShown(false))
    }
  }, [s.visible])

  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_, g) => y.setValue(Math.max(0, g.dy)),
        onPanResponderRelease: (_, g) => (g.dy > 120 || g.vy > 1 ? s.close() : animate(true)),
        onPanResponderTerminate: () => animate(true)
      }),
    [s.close, H, reduce]
  )

  // Screenshot of the app: the sheet steps aside, the screen is captured, the sheet comes back with the image attached.
  const screenshot = () => {
    Keyboard.dismiss()
    animate(false, () =>
      setTimeout(() => {
        captureScreen()
          .then((a) => a && setPending((p) => [...p, a]))
          .catch(() => {})
          .finally(() => animate(true))
      }, 120)
    )
  }

  const active = s.activeConversationId ? s.conversations.find((x) => x.id === s.activeConversationId) ?? null : null
  const inThread = !!s.activeConversationId || composing || s.conversations.length === 0
  const back = () => {
    setComposing(false)
    s.select(null)
  }
  const queued = Object.values(s.messages).reduce((n, l) => n + l.filter((m) => m.pending && m.pending !== 'failed').length, 0)
  const status =
    s.status === 'live' ? { color: c.ok, text: t.online }
    : s.status === 'offline' ? { color: c.danger, text: queued ? t.offline + ' · ' + fill(t.queuedN, { n: queued }) : t.offline }
    : s.status === 'error' ? { color: c.danger, text: t.error + ' · ' + t.retry }
    : { color: c.faint, text: t.connecting }

  const bottom = inline ? 0 : inset.bottom
  const home = (
    <HomeRows
      s={s} c={c} t={t} reduce={reduce} rate={runs['sub.write_review']} appName={appName}
      onOpen={() => go({ type: 'open' })} onErase={() => setErase('confirm')} onRate={() => store('write_review', appName ? fill(t.rateApp, { app: appName }) : t.rateThisApp)}
    />
  )
  const body = (
    <>
        <View {...(inline ? {} : pan.panHandlers)}>
          <View style={[st.grabber, { backgroundColor: c.line }]} />
          <View style={st.header}>
            {erase === 'confirm' || (!erase && (flow.screen || (inThread && s.conversations.length > 0))) ? (
              <Pressable onPress={erase ? () => setErase(null) : flow.screen ? () => go({ type: 'back' }) : back} hitSlop={10} accessibilityRole="button" accessibilityLabel={t.back} style={st.back}>
                <Chevron color={c.text} />
              </Pressable>
            ) : null}
            <Avatar c={c} label={title} size={32} />
            <View style={st.fill}>
              <T c={c} bold style={st.title} numberOfLines={1} accessibilityRole="header">{title}</T>
              <Pressable disabled={s.status !== 'error'} onPress={() => s.identify()} style={st.statusRow} accessibilityRole={s.status === 'error' ? 'button' : undefined} accessibilityLiveRegion="polite">
                <View style={[st.dot, { backgroundColor: status.color }]} />
                <T c={c} style={[st.status, { color: c.sub }]} numberOfLines={1}>{status.text}</T>
              </Pressable>
            </View>
            <Pressable onPress={s.close} hitSlop={10} accessibilityRole="button" accessibilityLabel={t.close} style={st.close}>
              <Cross color={c.sub} size={13} />
            </Pressable>
          </View>
        </View>
        <View style={[st.hair, { backgroundColor: c.line }]} />
        {erase ? (
          <Erase c={c} t={t} reduce={reduce} phase={erase} inset={bottom} onDelete={deleteAll} onCancel={() => setErase(null)} onClose={s.close} />
        ) : flow.screen ? (
          <Subscription s={s} c={c} t={t} flow={flow} go={go} runs={runs} store={store} reduce={reduce} inset={bottom} onChat={chat} />
        ) : inThread ? (
          <Thread
            s={s} c={c} t={t} team={team} conversation={active} quickReplies={quickReplies} reduce={reduce} inset={bottom}
            draft={draft} setDraft={setDraft} pending={pending} setPending={setPending} onScreenshot={screenshot}
            onSent={() => setComposing(false)} runs={runs} run={run} home={home}
          />
        ) : (
          <List s={s} c={c} t={t} inset={bottom} onNew={() => setComposing(true)} home={home} />
        )}
    </>
  )
  if (inline) return <View style={[st.fill, { backgroundColor: c.bg }]}>{body}</View>
  return (
    <Modal visible={shown} transparent animationType="none" statusBarTranslucent onRequestClose={s.close}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: c.backdrop, opacity: fade }]}>
        <Pressable style={st.fill} onPress={s.close} accessibilityLabel={t.close} />
      </Animated.View>
      <Animated.View
        accessibilityViewIsModal
        style={[st.sheet, { height: H, backgroundColor: c.bg, borderTopStartRadius: c.radius + 10, borderTopEndRadius: c.radius + 10, opacity: reduce ? fade : 1, transform: [{ translateY: y }] }]}
      >
        {body}
      </Animated.View>
    </Modal>
  )
}

function List({ s, c, t, inset, onNew, home }: { s: SupportApi; c: Resolved; t: Copy; inset: number; onNew: () => void; home: ReactNode }) {
  return (
    <View style={st.fill}>
      <FlatList
        data={s.conversations}
        ListHeaderComponent={<>{home}</>}
        keyExtractor={(x) => x.id}
        contentContainerStyle={st.listPad}
        renderItem={({ item }) => <ConvRow c={c} t={t} conv={item} unread={!!s.unreadBy[item.id]} onPress={() => s.select(item.id)} />}
      />
      <View style={[st.footer, { paddingBottom: 12 + inset }]}>
        <Pressable onPress={onNew} accessibilityRole="button" style={({ pressed }) => [st.cta, { backgroundColor: c.accent, opacity: pressed ? 0.85 : 1 }]}>
          <Plus color={c.onAccent} />
          <T c={c} bold style={[st.ctaText, { color: c.onAccent }]}>{t.newMessage}</T>
        </Pressable>
      </View>
    </View>
  )
}

const ConvRow = memo(function ConvRow({ c, t, conv, unread, onPress }: { c: Resolved; t: Copy; conv: Conversation; unread: boolean; onPress: () => void }) {
  const pill = conv.status === 'needs_human' ? { text: t.person, color: c.warn } : conv.status === 'resolved' || conv.status === 'closed' ? { text: t.resolved, color: c.ok } : null
  const who = conv.lastAuthor === 'user' ? t.you + ': ' : ''
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [st.row, pressed && { backgroundColor: c.raised }]}>
      <Avatar c={c} label={conv.subject ?? '?'} size={36} />
      <View style={st.fill}>
        <View style={st.rowTop}>
          <T c={c} bold={unread} style={st.rowTitle} numberOfLines={1}>{conv.subject ?? t.newMessage}</T>
          <T c={c} style={[st.meta, { color: c.faint }]}>{clock(conv.lastMessageAt)}</T>
        </View>
        <View style={st.rowTop}>
          <T c={c} style={[st.preview, { color: unread ? c.text : c.sub }]} numberOfLines={1}>{who + (conv.lastPreview ?? '')}</T>
          {pill ? (
            <View style={[st.pill, { backgroundColor: pill.color + '22' }]}>
              <T c={c} bold style={[st.pillText, { color: pill.color }]}>{pill.text}</T>
            </View>
          ) : null}
          {unread ? <View style={[st.unread, { backgroundColor: c.accent }]} /> : null}
        </View>
      </View>
    </Pressable>
  )
})

type Row =
  | { k: string; kind: 'msg'; m: Message; label: string | null; receipt: Receipt | null; gap: number }
  | { k: string; kind: 'typing'; who: string }
  | { k: string; kind: 'note'; text: string }
  | { k: string; kind: 'chips'; items: string[]; talk: boolean }
  | { k: string; kind: 'csat'; phase: 'ask' | 'thanks' }

interface ThreadProps {
  s: SupportApi
  c: Resolved
  t: Copy
  team: string
  conversation: Conversation | null
  quickReplies: string[]
  reduce: boolean
  inset: number
  draft: string
  setDraft: (v: string) => void
  pending: LocalAttachment[]
  setPending: (fn: (p: LocalAttachment[]) => LocalAttachment[]) => void
  onScreenshot: () => void
  onSent: () => void
  runs: Record<string, RunState>
  run: Run
  home: ReactNode
}

function Thread({ s, c, t, team, conversation, quickReplies, reduce, inset, draft, setDraft, pending, setPending, onScreenshot, onSent, runs, run, home }: ThreadProps) {
  const id = s.activeConversationId
  const messages = (id && s.messages[id]) || []
  const typing = id ? s.typing[id] : undefined
  const offline = s.status !== 'live'
  const handed = conversation?.status === 'needs_human'
  const closed = conversation?.status === 'resolved' || conversation?.status === 'closed'
  const since = useRef(Date.now()).current
  const [rated, setRated] = useState<string | null>(null)
  const who = answerer(s, team)
  const avatar = s.widget?.identity?.avatarUrl ?? null
  const disclose = !!s.widget?.showDisclosure

  const rows = useMemo(() => {
    const out: Row[] = disclose ? [{ k: 'disclosure', kind: 'note', text: t.disclosure }] : []
    const lastMine = messages.reduce((at, m, i) => (m.author === 'user' ? i : at), -1)
    messages.forEach((m, i) => {
      const prev = messages[i - 1]
      const first = !prev || prev.author !== m.author || m.createdAt - prev.createdAt > 5 * 60_000
      const label = (m.author === 'ai' || m.author === 'founder') && first ? who : null
      const receipt = i === lastMine || m.pending ? receiptOf(m, messages, conversation ?? undefined, offline) : null
      out.push({ k: m.localId ?? m.id, kind: 'msg', m, label, receipt, gap: first ? 12 : 3 })
    })
    const last = messages[messages.length - 1]
    if (typing) out.push({ k: 'typing', kind: 'typing', who })
    else if (last?.author === 'ai' && !handed && !closed) {
      const q = Array.isArray(last.meta?.['quickReplies']) ? (last.meta['quickReplies'] as string[]) : []
      out.push({ k: 'chips' + last.id, kind: 'chips', items: q.slice(0, 3), talk: true })
    }
    const csat = csatPrompt(conversation, !!id && rated === id)
    if (csat && id) out.push({ k: 'csat' + id, kind: 'csat', phase: csat })
    return out.reverse()
  }, [messages, typing, conversation, offline, handed, closed, t, who, disclose, rated, id])

  const last = messages[messages.length - 1]
  useEffect(() => {
    if (last && last.author !== 'user' && last.createdAt > since) AccessibilityInfo.announceForAccessibility?.((last.author === 'system' ? '' : who + ': ') + last.body)
  }, [last?.id])
  useEffect(() => {
    if (typing) AccessibilityInfo.announceForAccessibility?.(fill(t.typing, { who }))
  }, [typing])

  const send = (body: string, atts: LocalAttachment[] = []) => {
    s.send(body, id, atts)
    onSent()
  }

  const kb = useKeyboardInset()
  const empty = !messages.length
  return (
    <View style={[st.fill, { paddingBottom: kb }]}>
      {empty ? (
        <View style={st.empty}>
          {avatar ? <Image source={{ uri: avatar }} style={[st.face, { backgroundColor: c.raised }]} accessibilityIgnoresInvertColors /> : null}
          <T c={c} bold style={st.greet} accessibilityRole="header">{t.greeting}</T>
          {disclose ? <T c={c} style={[st.systemText, { color: c.sub }]}>{t.disclosure}</T> : null}
          <Chips c={c} items={quickReplies} reduce={reduce} onPick={(q) => send(q)} center />
          <View style={st.emptyHome}>{home}</View>
        </View>
      ) : (
        <FlatList
          inverted
          data={rows}
          keyExtractor={(r) => r.k}
          contentContainerStyle={st.thread}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          initialNumToRender={14}
          windowSize={9}
          removeClippedSubviews={Platform.OS === 'android'}
          renderItem={({ item }) =>
            item.kind === 'msg' ? (
              <Bubble
                r={item} c={c} t={t} avatar={avatar} runnable={(a) => can(s, a.kind, a.value ?? undefined)} fresh={item.m.createdAt > since - 1000} reduce={reduce} url={s.url} onRetry={s.retry}
                runs={runs} onRun={(key, a) => run(key, () => s.runAction(a, item.m.conversationId))}
              />
            ) : item.kind === 'csat' ? (
              <Csat
                c={c} t={t} reduce={reduce} phase={item.phase}
                onRate={(score, comment) => {
                  if (!id) return
                  s.rate(id, score, comment)
                  setRated(id)
                }}
              />
            ) : item.kind === 'note' ? (
              <View style={st.system}>
                <T c={c} style={[st.systemText, { color: c.sub }]}>{item.text}</T>
              </View>
            ) : item.kind === 'typing' ? (
              <View style={[st.theirs, st.typing]} accessible accessibilityLabel={fill(t.typing, { who: item.who })}>
                <T c={c} style={[st.label, { color: c.sub }]}>{item.who}</T>
                <View style={[st.bubble, { backgroundColor: c.raised, borderRadius: c.radius }]}>
                  <Dots color={c.sub} reduce={reduce} />
                </View>
              </View>
            ) : (
              <Chips c={c} items={item.items} reduce={reduce} onPick={(q) => send(q)} talk={t.talk} onTalk={() => id && s.handoff(id)} />
            )
          }
        />
      )}
      {handed ? (
        <View style={[st.strip, { borderColor: c.line }]} accessibilityLiveRegion="polite">
          <View style={[st.stripBar, { backgroundColor: c.warn }]} />
          <T c={c} style={[st.stripText, { color: c.sub }]}>{t.handedOff}</T>
        </View>
      ) : null}
      {s.aiConsent === null ? (
        <Reveal reduce={reduce} style={[st.consent, { backgroundColor: c.raised, borderRadius: c.radius - 4 }]}>
          <T c={c} style={[st.consentText, { color: c.sub }]}>{t.consent}</T>
          <View style={st.consentRow}>
            {[{ label: t.consentPerson, allowed: false }, { label: t.consentAllow, allowed: true }].map((o) => (
              <Pressable
                key={o.label} onPress={() => s.setAiConsent(o.allowed)} hitSlop={6} accessibilityRole="button" accessibilityLabel={o.label}
                style={({ pressed }) => [st.consentBtn, { borderColor: c.line, backgroundColor: pressed ? c.raised : c.bg }]}
              >
                <T c={c} bold style={st.consentBtnText}>{o.label}</T>
              </Pressable>
            ))}
          </View>
        </Reveal>
      ) : null}
      <Composer c={c} t={t} inset={inset} draft={draft} setDraft={setDraft} pending={pending} setPending={setPending} onScreenshot={onScreenshot} onSend={() => {
        send(draft, pending)
        setDraft('')
        setPending(() => [])
      }} />
    </View>
  )
}

const Bubble = memo(function Bubble({ r, c, t, avatar, runnable, fresh, reduce, url, onRetry, runs, onRun }: {
  r: Extract<Row, { kind: 'msg' }>; c: Resolved; t: Copy; avatar: string | null; runnable: (a: SupportAction) => boolean; fresh: boolean; reduce: boolean; url: (p: string) => string; onRetry: (id: string) => void
  runs: Record<string, RunState>; onRun: (key: string, a: SupportAction) => void
}) {
  const { m } = r
  const v = useRef(new Animated.Value(fresh && !reduce ? 0 : 1)).current
  useEffect(() => {
    if (fresh && !reduce) Animated.timing(v, { toValue: 1, useNativeDriver: true, ...motion.bubble }).start()
  }, [])
  if (m.author === 'system')
    return (
      <View style={[st.system, { marginTop: r.gap }]}>
        <T c={c} style={[st.systemText, { color: c.sub }]}>{m.body}</T>
      </View>
    )
  const mine = m.author === 'user'
  const atts = attachmentsOf(m)
  const rc = r.receipt
  const receiptText = rc ? (rc === 'failed' ? t.failed : t[rc] + (rc === 'seen' || rc === 'delivered' || rc === 'sent' ? ' · ' + clock(m.createdAt) : '')) : null
  const anim = { opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [4, 0] }) }] }
  const acts = mine ? [] : actionsOf(m).filter(runnable)
  const label = (mine ? t.you : r.label ?? '') + ': ' + (m.body || t.photo) + (receiptText ? '. ' + receiptText : '')
  return (
    <Animated.View style={[mine ? st.mine : st.theirs, { marginTop: r.gap }, anim]} accessible={!acts.length} accessibilityLabel={acts.length ? undefined : label}>
      {r.label ? (
        <View style={st.labelRow}>
          {avatar ? <Image source={{ uri: avatar }} style={[st.labelFace, { backgroundColor: c.raised }]} accessibilityIgnoresInvertColors /> : null}
          <T c={c} style={[st.label, { color: c.sub }]}>{r.label}</T>
        </View>
      ) : null}
      {atts.map((a, i) => {
        const w = 200
        const h = a.width && a.height ? Math.min(260, Math.round((w * a.height) / a.width)) : 150
        return <Image key={i} source={{ uri: a.uri ?? url(a.path ?? '') }} style={[st.image, { width: w, height: h, borderRadius: c.radius - 4, backgroundColor: c.raised, opacity: m.pending ? 0.6 : 1 }]} accessibilityIgnoresInvertColors />
      })}
      {m.body ? (
        <View
          accessible={!!acts.length} accessibilityLabel={acts.length ? label : undefined}
          style={[st.bubble, { backgroundColor: mine ? c.accent : c.raised, borderRadius: c.radius, opacity: m.pending === 'failed' ? 0.6 : 1 }]}
        >
          <T c={c} style={[st.body, { color: mine ? c.onAccent : c.text }]}>{m.body}</T>
        </View>
      ) : null}
      {acts.length ? (
        <View style={st.actions}>
          {acts.map((a) => {
            const key = m.id + ':' + a.id
            const state = runs[key]
            return (
              <Pressable
                key={a.id} onPress={() => onRun(key, a)} disabled={state === 'pending'} hitSlop={5}
                accessibilityRole="button" accessibilityLabel={a.label} accessibilityState={{ busy: state === 'pending' }} accessibilityValue={state ? { text: stateWord(t, state) } : undefined}
                style={({ pressed }) => [st.chip, st.action, { borderColor: state === 'failed' ? c.danger + '66' : c.line, backgroundColor: pressed ? c.raised : c.bg }]}
              >
                <T c={c} style={st.chipText} numberOfLines={1}>{a.label}</T>
                <StateMark c={c} state={state} reduce={reduce} />
              </Pressable>
            )
          })}
        </View>
      ) : null}
      {receiptText ? (
        <Pressable disabled={rc !== 'failed'} onPress={() => m.localId && onRetry(m.localId)} hitSlop={8} style={st.receipt} accessibilityRole={rc === 'failed' ? 'button' : undefined}>
          {rc === 'queued' ? <Clock color={c.faint} /> : null}
          <T c={c} style={[st.receiptText, { color: rc === 'failed' ? c.danger : c.faint }]}>{receiptText}</T>
        </Pressable>
      ) : null}
    </Animated.View>
  )
})

function Chips({ c, items, reduce, onPick, talk, onTalk, center }: { c: Resolved; items: string[]; reduce: boolean; onPick: (q: string) => void; talk?: string; onTalk?: () => void; center?: boolean }) {
  const all = talk ? [...items, talk] : items
  const vals = useRef(all.map(() => new Animated.Value(reduce ? 1 : 0))).current
  useEffect(() => {
    if (!reduce) Animated.stagger(motion.chips.stagger, vals.map((v) => Animated.timing(v, { toValue: 1, duration: motion.chips.duration, useNativeDriver: true }))).start()
  }, [])
  if (!all.length) return null
  return (
    <View style={[st.chips, center && st.chipsCenter]}>
      {all.map((q, i) => {
        const isTalk = !!talk && i === all.length - 1
        const v = vals[i] ?? new Animated.Value(1)
        return (
          <Animated.View key={q + i} style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }] }}>
            <Pressable
              onPress={() => (isTalk ? onTalk?.() : onPick(q))}
              accessibilityRole="button"
              style={({ pressed }) => [st.chip, { borderColor: isTalk ? c.accent + '55' : c.line, backgroundColor: pressed ? c.raised : c.bg }]}
            >
              <T c={c} style={[st.chipText, { color: isTalk ? c.accent : c.text }]}>{q}</T>
            </Pressable>
          </Animated.View>
        )
      })}
    </View>
  )
}

const stateWord = (t: Copy, state: RunState) => (state === 'pending' ? t.actionPending : state === 'done' ? t.actionDone : t.actionFailed)

// Pending: a sliding bar; done: a tick; failed: an alert mark (dee68144). Idle shows the fallback (a row's chevron).
function StateMark({ c, state, reduce, fallback = null }: { c: Resolved; state?: RunState; reduce: boolean; fallback?: ReactNode }) {
  if (state === 'pending') return <LoadingBar color={c.sub} reduce={reduce} />
  if (state === 'done') return <Tick color={c.ok} />
  if (state === 'failed') return <Alert color={c.danger} />
  return <>{fallback}</>
}

// "Did this help?" with Yes / No pills (Wolt), a one-line comment after No (WHOOP), then a small thanks line.
function Csat({ c, t, reduce, phase, onRate }: { c: Resolved; t: Copy; reduce: boolean; phase: 'ask' | 'thanks'; onRate: (score: 1 | -1, comment?: string) => void }) {
  const [commenting, setCommenting] = useState(false)
  const [text, setText] = useState('')
  if (phase === 'thanks')
    return (
      <Reveal reduce={reduce} style={[st.system, st.csat]}>
        <T c={c} style={[st.systemText, { color: c.sub }]}>{t.csatThanks}</T>
      </Reveal>
    )
  const sendNo = () => onRate(-1, text.trim() || undefined)
  return (
    <Reveal reduce={reduce} style={st.csat}>
      <T c={c} style={[st.systemText, { color: c.sub }]}>{t.csatAsk}</T>
      {commenting ? (
        <View style={[st.field, st.csatField, { borderColor: c.line, borderRadius: c.radius + 4, backgroundColor: c.bg }]}>
          <TextInput
            value={text} onChangeText={setText} placeholder={t.csatComment} placeholderTextColor={c.faint} maxLength={500} autoFocus
            returnKeyType="send" onSubmitEditing={sendNo} maxFontSizeMultiplier={2} accessibilityLabel={t.csatComment}
            style={[st.input, st.csatInput, font(c), { color: c.text }]}
          />
          <Pressable onPress={sendNo} hitSlop={6} accessibilityRole="button" accessibilityLabel={t.send} style={[st.send, { backgroundColor: c.accent }]}>
            <ArrowUp color={c.onAccent} />
          </Pressable>
        </View>
      ) : (
        <View style={[st.chips, st.chipsCenter, st.csatRow]}>
          {([1, -1] as const).map((score) => {
            const word = score === 1 ? t.csatYes : t.csatNo
            return (
              <Pressable
                key={score} onPress={() => (score === 1 ? onRate(1) : setCommenting(true))} hitSlop={5}
                accessibilityRole="button" accessibilityLabel={t.csatAsk + ' ' + word}
                style={({ pressed }) => [st.chip, st.action, { borderColor: c.line, backgroundColor: pressed ? c.raised : c.bg }]}
              >
                <Thumb up={score === 1} color={c.text} />
                <T c={c} style={st.chipText}>{word}</T>
              </Pressable>
            )
          })}
        </View>
      )}
    </Reveal>
  )
}

interface Item {
  key: string
  label: string
  over?: string
  detail?: string
  danger?: boolean
  state?: RunState
  onPress: () => void
}

// Grouped rows with hairlines between them (Stardust / Citi Bike subscription rows, Headspace settings list).
function Menu({ c, t, reduce, items }: { c: Resolved; t: Copy; reduce: boolean; items: (Item | false | null | undefined)[] }) {
  const rows = items.filter((x): x is Item => !!x)
  if (!rows.length) return null
  return (
    <View style={[st.group, { borderColor: c.line, borderRadius: c.radius - 4 }]}>
      {rows.map((x, i) => (
        <Pressable
          key={x.key} onPress={x.onPress} disabled={x.state === 'pending'}
          accessibilityRole="button" accessibilityLabel={[x.over, x.label, x.detail].filter(Boolean).join(', ')}
          accessibilityState={{ busy: x.state === 'pending' }} accessibilityValue={x.state ? { text: stateWord(t, x.state) } : undefined}
          style={({ pressed }) => [st.menuRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.line }, pressed && { backgroundColor: c.raised }]}
        >
          <View style={st.fill}>
            {x.over ? <T c={c} style={[st.menuOver, { color: c.sub }]}>{x.over}</T> : null}
            <T c={c} bold={!!x.over} style={[st.menuLabel, x.danger && { color: c.danger }]} numberOfLines={2}>{x.label}</T>
            {x.detail ? <T c={c} style={[st.menuDetail, { color: c.sub }]} numberOfLines={1}>{x.detail}</T> : null}
          </View>
          <StateMark c={c} state={x.state} reduce={reduce} fallback={<Forward color={c.faint} />} />
        </Pressable>
      ))}
    </View>
  )
}

// One pill style for every choice on these screens, so no option outweighs another (b904b978 equal pair).
function Btn({ c, t, label, state, reduce, onPress, style, danger, disabled }: {
  c: Resolved; t: Copy; label: string; state?: RunState; reduce: boolean; onPress: () => void; style?: object; danger?: boolean; disabled?: boolean
}) {
  const off = disabled || state === 'pending'
  return (
    <Pressable
      onPress={onPress} disabled={off} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ busy: state === 'pending', disabled: off }} accessibilityValue={state ? { text: stateWord(t, state) } : undefined}
      style={({ pressed }) => [st.btn, { backgroundColor: danger ? c.danger : pressed ? c.line : c.raised, opacity: danger && pressed ? 0.85 : disabled ? 0.5 : 1 }, style]}
    >
      <T c={c} bold style={[st.btnText, danger && { color: '#FFFFFF' }]} numberOfLines={2}>{label}</T>
      <StateMark c={danger ? { ...c, sub: '#FFFFFF' } : c} state={state} reduce={reduce} />
    </Pressable>
  )
}

type ErasePhase = 'confirm' | 'working' | 'done' | 'pending'

// Delete my data: an inline confirm with Cancel and Delete side by side (Phantom), then one result and a single Close
// (Fresha for done, Shop for a request that finishes later).
function Erase({ c, t, reduce, phase, inset, onDelete, onCancel, onClose }: {
  c: Resolved; t: Copy; reduce: boolean; phase: ErasePhase; inset: number; onDelete: () => void; onCancel: () => void; onClose: () => void
}) {
  const result = phase === 'done' || phase === 'pending'
  const mark = phase === 'done' ? c.ok : phase === 'pending' ? c.raised : c.danger
  return (
    <View style={[st.fill, st.erase, { paddingBottom: 16 + inset }]}>
      <Reveal key={result ? 'result' : 'confirm'} reduce={reduce} style={st.eraseBody}>
        <View style={[st.eraseMark, { backgroundColor: mark }]}>
          {phase === 'done' ? <Tick color="#FFFFFF" size={26} /> : phase === 'pending' ? <Clock color={c.sub} size={26} /> : <Trash color="#FFFFFF" size={26} />}
        </View>
        <T c={c} bold style={st.eraseTitle} accessibilityRole="header">{phase === 'done' ? t.deleted : phase === 'pending' ? t.deletePending : t.deleteConfirm}</T>
      </Reveal>
      {result ? (
        <Btn c={c} t={t} reduce={reduce} label={t.close} onPress={onClose} />
      ) : (
        <View style={st.pair}>
          <Btn c={c} t={t} reduce={reduce} label={t.cancel} disabled={phase === 'working'} onPress={onCancel} style={st.fill} />
          <Btn c={c} t={t} reduce={reduce} label={t.deleteBtn} danger state={phase === 'working' ? 'pending' : undefined} onPress={onDelete} style={st.fill} />
        </View>
      )}
    </View>
  )
}

// Home rows: the Subscription row (plan, price, next date) when the host gave one, and "Rate {app}" (§3.10, §3.11).
function HomeRows({ s, c, t, reduce, rate, appName, onOpen, onRate, onErase }: {
  s: SupportApi; c: Resolved; t: Copy; reduce: boolean; rate?: RunState; appName?: string; onOpen: () => void; onRate: () => void; onErase: () => void
}) {
  const sub = s.subscription && s.subscription.status !== 'none' ? s.subscription : null
  const sum = sub ? subscriptionSummary(sub, t, day) : null
  const items: (Item | null)[] = [
    sum ? { key: 'sub', over: t.subscription, label: sum.plan, detail: sum.detail, onPress: onOpen } : null,
    can(s, 'write_review') ? { key: 'rate', label: appName ? fill(t.rateApp, { app: appName }) : t.rateThisApp, state: rate, onPress: onRate } : null,
    { key: 'erase', label: t.deleteData, danger: true, onPress: onErase }
  ]
  return (
    <View style={st.home}>
      <Menu c={c} t={t} reduce={reduce} items={items} />
    </View>
  )
}

// Subscription, cancel reason, the one alternative, and the help-first refund screen (§3.10).
function Subscription({ s, c, t, flow, go, runs, store, reduce, inset, onChat }: {
  s: SupportApi; c: Resolved; t: Copy; flow: CancelFlow; go: (e: FlowEvent) => void; runs: Record<string, RunState>
  store: (kind: ActionKind, label: string) => void; reduce: boolean; inset: number; onChat: () => void
}) {
  const sub = s.subscription
  const head = (text: string) => <T c={c} bold style={st.subTitle} accessibilityRole="header">{text}</T>
  const row = (kind: ActionKind, label: string): Item | null => (can(s, kind) ? { key: kind, label, state: runs['sub.' + kind], onPress: () => store(kind, label) } : null)
  const toStore = fill(t.cancelIn, { store: storeName(sub, Platform.OS === 'android') })
  const sum = sub ? subscriptionSummary(sub, t, day) : null
  let body: ReactNode = null
  if (flow.screen === 'sub')
    body = (
      <>
        {head(t.subscription)}
        {sum ? (
          <View style={[st.group, st.summary, { borderColor: c.line, borderRadius: c.radius - 4 }]} accessible accessibilityLabel={sum.plan + ', ' + sum.detail}>
            <T c={c} bold style={st.plan}>{sum.plan}</T>
            {sum.detail ? <T c={c} style={[st.menuDetail, { color: c.sub }]}>{sum.detail}</T> : null}
          </View>
        ) : null}
        <Menu
          c={c} t={t} reduce={reduce}
          items={[
            row('manage_subscription', t.manage),
            row('restore', t.restore),
            row('redeem_code', t.redeem),
            { key: 'refund', label: t.refund, onPress: () => go({ type: 'refund' }) },
            sub && canCancel(sub) ? { key: 'cancel', label: t.cancelSub, danger: true, onPress: () => go({ type: 'cancel' }) } : null
          ]}
        />
      </>
    )
  else if (flow.screen === 'reason')
    body = (
      <>
        {head(t.reasonTitle)}
        <View style={st.options}>
          {cancelReasons.map((r) => {
            const label = t[('reason_' + r) as keyof Copy]
            return (
              <Pressable
                key={r} onPress={() => go({ type: 'pick', reason: r })} accessibilityRole="button" accessibilityLabel={label}
                style={({ pressed }) => [st.option, { borderColor: c.line, borderRadius: c.radius - 4, backgroundColor: pressed ? c.raised : c.bg }]}
              >
                <T c={c} style={st.menuLabel}>{label}</T>
              </Pressable>
            )
          })}
        </View>
        <View style={st.pair}>
          <Btn c={c} t={t} reduce={reduce} label={t.skip} onPress={() => go({ type: 'pick', reason: null })} style={st.fill} />
          <Btn c={c} t={t} reduce={reduce} label={toStore} state={runs['sub.manage_subscription']} onPress={() => go({ type: 'store' })} style={st.fill} />
        </View>
      </>
    )
  else if (flow.screen === 'offer')
    body = (
      <>
        {head(t.offerTitle)}
        <View style={st.stack}>
          <Btn c={c} t={t} reduce={reduce} label={flow.offer?.label ?? ''} onPress={() => go({ type: 'accept' })} />
          <Btn c={c} t={t} reduce={reduce} label={t.continueCancel} state={runs['sub.manage_subscription']} onPress={() => go({ type: 'continue' })} />
        </View>
      </>
    )
  else if (flow.screen === 'refund')
    body = (
      <>
        {head(t.refund)}
        <T c={c} style={[st.subLine, { color: c.sub }]}>{t.refundHelp}</T>
        <Menu c={c} t={t} reduce={reduce} items={[row('restore', t.restore), { key: 'chat', label: t.chatWithUs, onPress: onChat }]} />
        <Btn c={c} t={t} reduce={reduce} label={t.refund} state={runs['sub.request_refund']} onPress={() => go({ type: 'requestRefund' })} style={st.below} />
      </>
    )
  return <ScrollView contentContainerStyle={[st.subPad, { paddingBottom: 16 + inset }]}>{body}</ScrollView>
}

function useKeyboardInset(): number {
  const [h, setH] = useState(0)
  useEffect(() => {
    if (Platform.OS !== 'ios') return
    const move = (e: KeyboardEvent, next: number) => {
      LayoutAnimation.configureNext({ duration: e.duration || 250, update: { type: LayoutAnimation.Types.keyboard } })
      setH(next)
    }
    const a = Keyboard.addListener('keyboardWillChangeFrame', (e) => {
      const screen = Dimensions.get('screen').height
      move(e, Math.max(0, screen - e.endCoordinates.screenY))
    })
    const b = Keyboard.addListener('keyboardWillHide', (e) => move(e, 0))
    return () => (a.remove(), b.remove())
  }, [])
  return h
}

function Composer({ c, t, inset, draft, setDraft, pending, setPending, onScreenshot, onSend }: {
  c: Resolved; t: Copy; inset: number; draft: string; setDraft: (v: string) => void; pending: LocalAttachment[]
  setPending: (fn: (p: LocalAttachment[]) => LocalAttachment[]) => void; onScreenshot: () => void; onSend: () => void
}) {
  const [kb, setKb] = useState(false)
  const [menu, setMenu] = useState(false)
  useEffect(() => {
    const ios = Platform.OS === 'ios'
    const a = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => setKb(true))
    const b = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setKb(false))
    return () => (a.remove(), b.remove())
  }, [])
  const peers = attachPeers()
  const photo = () => pickPhoto().then((a) => a && setPending((p) => [...p, a]), () => {})
  const options = [peers.picker ? { label: t.photo, run: photo } : null, peers.shot ? { label: t.screenshot, run: onScreenshot } : null].filter((x) => !!x)
  const attach = () => {
    if (options.length === 1) return options[0].run()
    if (Platform.OS === 'ios') return ActionSheetIOS.showActionSheetWithOptions({ options: [...options.map((o) => o.label), t.cancel], cancelButtonIndex: options.length }, (i) => options[i]?.run())
    setMenu((x) => !x)
  }
  const ready = !!draft.trim() || pending.length > 0
  return (
    <View style={[st.composer, { paddingBottom: kb ? 8 : 8 + inset }]}>
      {menu ? (
        <View style={st.chips}>
          {options.map((o) => (
            <Pressable key={o.label} onPress={() => (setMenu(false), o.run())} accessibilityRole="button" style={[st.chip, { borderColor: c.line }]}>
              <T c={c} style={st.chipText}>{o.label}</T>
            </Pressable>
          ))}
        </View>
      ) : null}
      {pending.length ? (
        <View style={st.pending}>
          {pending.map((a, i) => (
            <View key={a.uri + i}>
              <Image source={{ uri: a.uri }} style={[st.thumb, { borderRadius: c.radius / 2, backgroundColor: c.raised }]} />
              <Pressable onPress={() => setPending((p) => p.filter((_, j) => j !== i))} hitSlop={8} accessibilityRole="button" accessibilityLabel={t.remove} style={[st.thumbX, { backgroundColor: c.text, borderColor: c.bg }]}>
                <Cross color={c.bg} size={7} />
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      <View style={[st.field, { borderColor: c.line, borderRadius: c.radius + 4, backgroundColor: c.bg }]}>
        {options.length ? (
          <Pressable onPress={attach} hitSlop={6} accessibilityRole="button" accessibilityLabel={t.attach} style={st.attach}>
            <Plus color={c.sub} />
          </Pressable>
        ) : (
          <View style={st.attachGap} />
        )}
        <TextInput
          value={draft}
          onChangeText={setDraft}
          placeholder={t.placeholder}
          placeholderTextColor={c.faint}
          multiline
          maxFontSizeMultiplier={2}
          accessibilityLabel={t.placeholder}
          style={[st.input, font(c), { color: c.text }]}
        />
        <Pressable onPress={onSend} disabled={!ready} accessibilityRole="button" accessibilityLabel={t.send} accessibilityState={{ disabled: !ready }} style={[st.send, { backgroundColor: ready ? c.accent : c.raised }]}>
          <ArrowUp color={ready ? c.onAccent : c.faint} />
        </Pressable>
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  fill: { flex: 1 },
  sheet: { position: 'absolute', start: 0, end: 0, bottom: 0, overflow: 'hidden' },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 2.5, marginTop: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12 },
  back: { width: 24, height: 32, justifyContent: 'center' },
  title: { fontSize: 16, lineHeight: 20 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1, alignSelf: 'flex-start' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  status: { fontSize: 12, lineHeight: 16 },
  close: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  hair: { height: StyleSheet.hairlineWidth },
  listPad: { paddingVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowTitle: { flex: 1, fontSize: 15, lineHeight: 20 },
  preview: { flex: 1, fontSize: 14, lineHeight: 19 },
  meta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  unread: { width: 8, height: 8, borderRadius: 4 },
  pill: { borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { fontSize: 11, lineHeight: 14 },
  footer: { paddingHorizontal: 16, paddingTop: 8 },
  cta: { minHeight: 46, borderRadius: 23, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 20 },
  ctaText: { fontSize: 16 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24, gap: 12 },
  greet: { fontSize: 20, lineHeight: 26, textAlign: 'center' },
  face: { width: 44, height: 44, borderRadius: 22 },
  labelFace: { width: 16, height: 16, borderRadius: 8 },
  thread: { paddingHorizontal: 14, paddingVertical: 12 },
  mine: { alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '82%' },
  theirs: { alignSelf: 'flex-start', alignItems: 'flex-start', maxWidth: '82%' },
  typing: { marginTop: 12 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: 4, marginStart: 4 },
  label: { fontSize: 12, lineHeight: 16 },
  bubble: { paddingHorizontal: 13, paddingVertical: 8 },
  body: { fontSize: 16, lineHeight: 21 },
  image: { marginBottom: 3 },
  receipt: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, marginEnd: 4 },
  receiptText: { fontSize: 12, lineHeight: 16 },
  system: { alignSelf: 'center', paddingVertical: 4 },
  systemText: { fontSize: 12, lineHeight: 16, textAlign: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  chipsCenter: { justifyContent: 'center' },
  chip: { minHeight: 34, borderRadius: 17, borderWidth: 1, paddingHorizontal: 14, justifyContent: 'center' },
  chipText: { fontSize: 15, lineHeight: 20 },
  strip: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginBottom: 2, paddingVertical: 8 },
  stripBar: { width: 3, height: 16, borderRadius: 1.5 },
  stripText: { fontSize: 13, lineHeight: 18 },
  composer: { paddingHorizontal: 12, paddingTop: 6 },
  pending: { flexDirection: 'row', gap: 8, paddingBottom: 8, paddingHorizontal: 4 },
  thumb: { width: 56, height: 56 },
  thumbX: { position: 'absolute', top: -6, end: -6, width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  field: { flexDirection: 'row', alignItems: 'flex-end', borderWidth: 1, paddingEnd: 5, paddingVertical: 5 },
  attach: { width: 38, height: 32, alignItems: 'center', justifyContent: 'center' },
  attachGap: { width: 12 },
  input: { flex: 1, minHeight: 32, maxHeight: 132, fontSize: 16, lineHeight: 21, paddingTop: 6, paddingBottom: 5, paddingHorizontal: 0 },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginStart: 6 },
  emptyHome: { alignSelf: 'stretch', marginTop: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  consent: { marginHorizontal: 12, marginBottom: 6, paddingHorizontal: 12, paddingVertical: 10 },
  consentText: { fontSize: 13, lineHeight: 18 },
  consentRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 8 },
  consentBtn: { minHeight: 32, borderRadius: 16, borderWidth: 1, paddingHorizontal: 14, justifyContent: 'center' },
  consentBtnText: { fontSize: 14, lineHeight: 18 },
  csat: { alignSelf: 'center', alignItems: 'center', marginTop: 16, maxWidth: '100%' },
  csatRow: { marginTop: 8 },
  csatField: { marginTop: 8, alignSelf: 'stretch', minWidth: 280 },
  csatInput: { paddingStart: 14 },
  home: { paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 },
  group: { borderWidth: 1, overflow: 'hidden' },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 14, paddingVertical: 10 },
  menuOver: { fontSize: 12, lineHeight: 16 },
  menuLabel: { fontSize: 15, lineHeight: 20 },
  menuDetail: { fontSize: 13, lineHeight: 18 },
  subPad: { paddingHorizontal: 16, paddingTop: 16, gap: 12 },
  subTitle: { fontSize: 20, lineHeight: 26 },
  subLine: { fontSize: 14, lineHeight: 19, marginTop: -6 },
  summary: { paddingHorizontal: 14, paddingVertical: 12, gap: 2 },
  plan: { fontSize: 17, lineHeight: 22 },
  options: { gap: 8 },
  option: { minHeight: 48, borderWidth: 1, paddingHorizontal: 14, justifyContent: 'center' },
  pair: { flexDirection: 'row', gap: 8 },
  stack: { gap: 8 },
  below: { marginTop: 4 },
  btn: { minHeight: 46, borderRadius: 23, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 18, paddingVertical: 8 },
  btnText: { fontSize: 15, lineHeight: 20, textAlign: 'center', flexShrink: 1 },
  erase: { paddingHorizontal: 16 },
  eraseBody: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 8 },
  eraseMark: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  eraseTitle: { fontSize: 20, lineHeight: 26, textAlign: 'center' }
})
