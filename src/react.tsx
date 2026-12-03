// React bindings: <ShotikSupportProvider> (state, AppState catch-up, the widget), useSupport(), <SupportWidget/> (an
// optional floating launcher with an unread badge, the friction chip, and the chat sheet, mounted on first open only)
// and <SupportFrictionChip/> for hosts that place the chip themselves.

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { AppState, Platform, StyleSheet, useColorScheme } from 'react-native'
import type { StyleProp, ViewStyle } from 'react-native'
import { SupportClient } from './client'
import type { ActionKind, ActionResult, CancelReason, LocalAttachment, SupportAction, SupportEventKind, SupportState, UserInfo } from './client'
import { nativeDevice } from './native'
import { FrictionChip, Launcher, useReduceMotion } from './parts'
import { Sheet } from './sheet'
import { ShotikSupport } from './support'
import { copyFor, resolveTheme } from './theme'
import type { SupportTheme } from './theme'

const Ctx = createContext<SupportClient | null>(null)

export interface WidgetProps {
  // Header title (default "Support" in the user's language).
  title?: string
  // Who answers until the server's identity ("<name> · <App> Support") loads (default "Team").
  teamName?: string
  // Brand: accent, onAccent, radius, font, fontBold, scheme, light/dark color overrides.
  theme?: SupportTheme
  // Show the floating launcher with the unread badge (default false: open with ShotikSupport.open()).
  launcher?: boolean
  launcherStyle?: StyleProp<ViewStyle>
  // Chips on the empty thread; a tap sends it as the first message.
  quickReplies?: string[]
  // 'en' | 'ru' (or any tag; unknown languages fall back to en). Default: the device locale.
  locale?: string
  // Deprecated: use theme.accent.
  accentColor?: string
  // Your app's name for the "Rate {app}" row (default "Rate the app").
  appName?: string
  // Show the "Something wrong? Write to us" chip after friction (default true; false when you place <SupportFrictionChip/>).
  frictionChip?: boolean
}

export interface ProviderProps extends WidgetProps {
  appKey?: string
  serverUrl?: string
  children?: ReactNode
  widget?: boolean
}

export function ShotikSupportProvider({ appKey, serverUrl, children, widget = true, ...ui }: ProviderProps) {
  const configured = useMemo(() => (appKey ? ShotikSupport.configure({ appKey, serverUrl }) : ShotikSupport.client), [appKey, serverUrl])
  const [client, setClient] = useState<SupportClient | null>(configured)
  useEffect(() => {
    setClient(configured)
    return ShotikSupport.onConfigure(setClient)
  }, [configured])
  useEffect(() => {
    if (!client) return
    client.ensureIdentified().catch(() => {})
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') client.foreground()
      else if (s === 'background') client.disconnect()
    })
    return () => sub.remove()
  }, [client])
  return (
    <Ctx.Provider value={client}>
      {children}
      {widget && client ? <SupportWidget {...ui} /> : null}
    </Ctx.Provider>
  )
}

const idle: SupportState = { status: 'idle', userId: null, conversations: [], messages: {}, unread: 0, unreadBy: {}, open: false, activeConversationId: null, error: null, typing: {}, aiConsent: null, subscription: null, widget: null, friction: null }
const noop = () => () => {}

export function useSupport() {
  const client = useContext(Ctx) ?? ShotikSupport.client
  const state = useSyncExternalStore(client ? client.subscribe : noop, client ? client.getState : () => idle, client ? client.getState : () => idle)
  return useMemo(
    () => ({
      ...state,
      visible: state.open,
      client,
      send: (body: string, conversationId?: string | null, attachments?: LocalAttachment[]) => client?.send(body, conversationId, attachments) ?? null,
      retry: (localId: string) => client?.retry(localId),
      handoff: (conversationId: string) => client?.handoff(conversationId).catch(() => {}),
      url: (path: string) => client?.url(path) ?? path,
      open: (conversationId?: string | null) => client?.open(conversationId),
      close: () => client?.close(),
      select: (conversationId: string | null) => client?.select(conversationId),
      identify: (user?: UserInfo) => client?.identify(user) ?? Promise.resolve(),
      setAiConsent: (allowed: boolean) => client?.setAiConsent(allowed).catch(() => {}),
      runAction: (action: SupportAction, conversationId?: string | null): Promise<ActionResult> => client?.runAction(action, conversationId) ?? Promise.resolve('failed'),
      // Whether an action can do anything here: a handler for its kind, or a store URL fallback it can open.
      canRun: (kind: ActionKind, value?: string) => !!client && client.canRun(kind, value),
      track: (kind: SupportEventKind, data?: Record<string, string | number | boolean>, conversationId?: string | null) => client?.track(kind, data, conversationId),
      rate: (conversationId: string, score: 1 | -1, comment?: string) => client?.rate(conversationId, score, comment).catch(() => {}),
      askForOffer: (reason: CancelReason) => client?.askForOffer(reason),
      // Delete my data (§3.13): 'done' once the server erased it, 'pending' while the request waits for the network.
      deleteMyData: (): Promise<'done' | 'pending'> => client?.deleteMyData() ?? Promise.resolve('done'),
      openFriction: () => client?.openFriction(),
      dismissFriction: () => client?.dismissFriction()
    }),
    [state, client]
  )
}

export type SupportApi = ReturnType<typeof useSupport>

// The sheet embedded in a screen of your own (or a preview): no Modal, at the parent's size, fed by `api` (default: the live
// useSupport()). `presentation="modal"` renders the regular sheet driven by api.visible.
export interface SheetViewProps extends Omit<WidgetProps, 'launcher' | 'launcherStyle'> {
  api?: SupportApi
  presentation?: 'modal' | 'inline'
}

function useLook(theme?: SupportTheme, accentColor?: string, locale?: string) {
  const system = useColorScheme() === 'dark' ? 'dark' : 'light'
  const c = useMemo(() => resolveTheme(accentColor && !theme?.accent ? { ...theme, accent: accentColor } : theme, system), [theme, accentColor, system])
  const t = useMemo(() => copyFor(locale ?? nativeDevice().locale), [locale])
  return { c, t }
}

export function SupportSheet({ api, presentation = 'inline', title, teamName, theme, quickReplies = [], locale, accentColor, appName }: SheetViewProps) {
  const live = useSupport()
  const s = api ?? live
  const { c, t } = useLook(theme, accentColor, locale)
  return <Sheet s={s} c={c} t={t} title={title ?? t.title} team={teamName ?? t.team} quickReplies={quickReplies} presentation={presentation} appName={appName} />
}

// The friction chip on its own, for hosts that place it (pass style to position it). Shows while state.friction is set.
export interface FrictionChipProps {
  theme?: SupportTheme
  locale?: string
  style?: StyleProp<ViewStyle>
}

export function SupportFrictionChip({ theme, locale, style }: FrictionChipProps) {
  const s = useSupport()
  const { c, t } = useLook(theme, undefined, locale)
  const reduce = useReduceMotion()
  if (!s.friction || s.visible) return null
  return <FrictionChip c={c} t={t} reduce={reduce} onOpen={s.openFriction} onClose={s.dismissFriction} style={style} />
}

// A route that opens the widget and steps back, so <scheme>://support deep links and push taps land in support.
// Expo Router: export { SupportRoute as default } from '@shotik/react-native' in app/support.tsx.
export function SupportRoute() {
  useEffect(() => {
    try {
      const { router } = require('expo-router') as { router: { canGoBack(): boolean; back(): void; replace(href: string): void } }
      if (router.canGoBack()) router.back()
      else router.replace('/')
    } catch {}
    setTimeout(() => ShotikSupport.open(), 450)
  }, [])
  return null
}

// Nothing but the (optional) launcher renders until the first open; the sheet stays mounted afterwards.
export function SupportWidget({ title, teamName, theme, launcher = false, launcherStyle, quickReplies = [], locale, accentColor, appName, frictionChip = true }: WidgetProps) {
  const s = useSupport()
  const { c, t } = useLook(theme, accentColor, locale)
  const reduce = useReduceMotion()
  const [mounted, setMounted] = useState(s.visible)
  useEffect(() => {
    if (s.visible) setMounted(true)
  }, [s.visible])
  return (
    <>
      {frictionChip && s.friction && !s.visible ? <FrictionChip c={c} t={t} reduce={reduce} onOpen={s.openFriction} onClose={s.dismissFriction} style={launcher ? st.aboveLauncher : undefined} /> : null}
      {launcher && !s.visible ? <Launcher c={c} t={t} unread={s.unread} onPress={() => s.open()} style={launcherStyle} /> : null}
      {mounted ? <Sheet s={s} c={c} t={t} title={title ?? t.title} team={teamName ?? t.team} quickReplies={quickReplies} appName={appName} /> : null}
    </>
  )
}

const st = StyleSheet.create({
  // The chip sits above the 56 pt launcher with a 16 pt gap.
  aboveLauncher: { bottom: (Platform.OS === 'ios' ? 40 : 24) + 56 + 16, end: 20, start: 20, alignItems: 'flex-end' }
})
