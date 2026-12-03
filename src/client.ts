// Shotik Support client: the platform-free core of the SDK. Identify (anonymous id persisted, merged on sign-in),
// conversations and messages over HTTP, live replies over the /support/v1/stream WebSocket with reconnect and backoff,
// an offline send queue with optimistic messages, and a pull for anything missed. No React Native imports, so it runs
// (and is tested) under plain Node as well as in the app.

// Where the SDK sends and when it may (PROTOCOL.md §1), for support and analytics alike (core.ts imports these).

// The Shotik ingest origin used when the app passes no serverUrl (RAH-264 §4). Defined here and only here; set to '' and
// the SDK sends nothing and warns once.
export const DEFAULT_SERVER = 'https://ingest.shotik.app'

const RETRY_AFTER_CAP = 3_600_000

// A release build: __DEV__ is false (Metro defines it in every app build) and the debug option is off.
export function releaseBuild(debug?: boolean): boolean {
  return (globalThis as { __DEV__?: boolean }).__DEV__ === false && !debug
}

// Hosts plain http may reach in a release build: loopback, *.local, IPv4 private and link-local ranges, IPv6 ULA.
export function localHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '::1') return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    if (v4.slice(1).some((o) => Number(o) > 255)) return false
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  return /^f[cd][0-9a-f]{2}:/.test(h)
}

// serverUrl as configured: DEFAULT_SERVER when absent, trailing slashes removed.
export function serverUrlOf(serverUrl: string | undefined): string {
  return (serverUrl || DEFAULT_SERVER).trim().replace(/\/+$/, '')
}

// The base URL requests go to, or null when the SDK must send nothing (no server configured, or plain http to a public
// host in a release build); null comes with one console.warn.
export function serverBase(serverUrl: string | undefined, dev: boolean): string | null {
  const url = serverUrlOf(serverUrl)
  if (!url) {
    console.warn('[shotik] no serverUrl: pass serverUrl to ShotikAnalytics.init and ShotikSupportProvider. Nothing is sent.')
    return null
  }
  const m = /^http:\/\/(?:[^/?#@]*@)?(\[[^\]]*\]|[^/?#:]*)/i.exec(url)
  if (m && !dev && !localHost(m[1])) {
    console.warn('[shotik] serverUrl ' + url + ' uses plain http to a public host in a release build. Nothing is sent: use https (plain http is allowed only for loopback, *.local and private network addresses).')
    return null
  }
  return url
}

// Retry-After (seconds or an HTTP date) as ms to wait, capped at 1 h; undefined when absent, invalid or already past.
export function retryAfterMs(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined
  const v = value.trim()
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - now
  return ms > 0 ? Math.min(ms, RETRY_AFTER_CAP) : undefined
}

// What one install shares between Support and Analytics: Delete my data erases both. ShotikAnalytics.init registers
// itself here, so the widget's row reaches it without the host wiring anything.
export interface ErasableAnalytics {
  forget(): Promise<boolean>
  reset(): Promise<void> | void
}
let installAnalytics: ErasableAnalytics | null = null
export function registerAnalytics(a: ErasableAnalytics | null): void {
  installAnalytics = a
}

export type Author = 'user' | 'ai' | 'founder' | 'system'
export type ConversationStatus = 'open' | 'needs_human' | 'resolved' | 'closed' | string
export type Status = 'idle' | 'identifying' | 'connecting' | 'live' | 'offline' | 'error'

export interface Conversation {
  id: string
  status: ConversationStatus
  subject: string | null
  lastMessageAt: number
  lastPreview: string | null
  lastAuthor: Author | null
  createdAt: number
  // User messages the founder has not read yet; 0 means everything you sent was seen.
  founderUnread?: number
  // "Did this help?" answer once the conversation was resolved: 1, -1, or null (not asked or not answered yet).
  csat?: 1 | -1 | null
}

// The user's subscription as the host app knows it (StoreKit 2, RevenueCat, Play Billing), PROTOCOL.md §3.8.
export interface Subscription {
  status: 'trial' | 'active' | 'grace' | 'billing_retry' | 'cancelled' | 'expired' | 'refunded' | 'none'
  product?: string | null
  period?: 'P1W' | 'P1M' | 'P3M' | 'P6M' | 'P1Y' | 'lifetime' | null
  price?: string | null
  renewsAt?: number | null
  expiresAt?: number | null
  trialEndsAt?: number | null
  willRenew?: boolean | null
  store?: 'app_store' | 'play' | 'stripe' | null
}

// A native button under a founder or AI message (PROTOCOL.md §3.9).
export type ActionKind = 'manage_subscription' | 'restore' | 'redeem_code' | 'change_plan' | 'request_refund' | 'open_url' | 'write_review' | 'custom'
export interface SupportAction {
  id: string
  kind: ActionKind
  label: string
  value?: string | null
}
export type ActionResult = 'done' | 'cancelled' | 'failed'
export const ACTION_KINDS: readonly ActionKind[] = ['manage_subscription', 'restore', 'redeem_code', 'change_plan', 'request_refund', 'open_url', 'write_review', 'custom']
// Runs an action tapped under a message. `kinds` lists what it handles (others go to the URL fallbacks); without it the
// handler claims every kind. Return nothing to fall back to the store pages.
export type ActionHandler = ((action: SupportAction, client: SupportClient) => ActionResult | void | Promise<ActionResult | void>) & { kinds?: readonly ActionKind[] }
export const actionsOf = (m: Message): SupportAction[] => (Array.isArray(m.meta?.['actions']) ? (m.meta['actions'] as SupportAction[]).filter((a) => a && typeof a.kind === 'string' && typeof a.label === 'string').slice(0, 3) : [])

export type CancelReason = 'too_expensive' | 'not_using' | 'bug' | 'mistake' | 'other'
// A save offer as the device sees it: the founder's words only. askForOffer() asks the founder, whose click sends the
// code or the plan change (nothing that touches money reaches the user without it).
export interface Offer {
  kind: 'chat'
  label: string
}
// The founder's widget settings for this user (GET /support/v1/config): one save offer per cancel reason (empty while
// this user is inside the offer cooldown), review rules, screens where the friction chip stays quiet, custom actions.
export interface WidgetConfig {
  offers: Partial<Record<CancelReason, Offer>>
  offerEligible: boolean
  review: { moments: Record<string, number>; minDaysSinceInstall: number; maxPerYear: number; quietDaysAfterFriction: number; quietDaysAfterRefundOrCancel: number }
  quietScreens: string[]
  customActions: { id: string; label: string }[]
  // Who answers: a first name or null, an avatar URL or null, and "<App> Support". Absent on servers before 0.4.
  identity?: { name: string | null; avatarUrl: string | null; team: string }
  // One quiet line at the start of the chat: replies may come from an AI assistant.
  showDisclosure?: boolean
}

// What the friction chip offers help for (PROTOCOL.md §3.12).
export interface Friction {
  kind: 'purchase_fail' | 'rage' | 'error'
  screen?: string | null
  element?: string | null
}
// Why a conversation started: the friction chip, or a save offer the user asked for (element = the cancel reason).
export type Trigger = Friction | { kind: 'offer'; screen?: null; element: CancelReason }

export type SupportEventKind =
  | 'action' | 'cancel_started' | 'cancel_reason' | 'offer_shown' | 'offer_accepted' | 'cancel_continued' | 'refund_help' | 'refund_requested'
  | 'review_prompt' | 'friction_shown' | 'friction_opened' | 'friction_dismissed'

// A picked photo or screenshot before upload (uri: file:// or data:), and the uploaded form in message meta.
export interface LocalAttachment {
  uri: string
  type?: string
  name?: string
  width?: number
  height?: number
}

export interface Attachment {
  id: string
  type: string
  size: number
  width: number | null
  height: number | null
  path: string
}

export type Receipt = 'sending' | 'queued' | 'failed' | 'sent' | 'delivered' | 'seen'
export type Typing = 'ai' | 'founder'

export interface Message {
  id: string
  conversationId: string
  author: Author
  body: string
  createdAt: number
  meta?: Record<string, unknown> | null
  // When the message reached the other side (Shotik for yours, the device for replies).
  deliveredAt?: number | null
  localId?: string
  pending?: 'sending' | 'waiting' | 'failed'
}

export interface UserInfo {
  userId?: string
  name?: string
  email?: string
  attributes?: Record<string, unknown>
}

export interface DeviceInfo {
  platform?: string
  osVersion?: string
  model?: string
  appVersion?: string
  build?: string
  locale?: string
  timezone?: string
}

export interface KeyValueStorage {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
  remove(key: string): Promise<void>
}

export interface SupportConfig {
  appKey: string
  // The ingest origin; DEFAULT_SERVER (src/client.ts) when absent. Release builds send nothing over plain http to a public host.
  serverUrl?: string
  storage?: KeyValueStorage
  device?: () => DeviceInfo | Promise<DeviceInfo>
  // Consent the host app already collected for AI-drafted replies (Apple 5.1.2(i)); the widget asks when it's unset.
  aiConsent?: boolean
  // Runs an action tapped under a message: revenueCatActions, storeKitActions, your own code, or combineActions of them.
  // Return the outcome; without a handler the URL fallbacks open through openUrl (Manage subscription, refund, redeem
  // code, review, links).
  onAction?: ActionHandler
  openUrl?: (url: string) => unknown
  // The native review prompt (StoreKit requestReview / Play In-App Review). Called only by reviewMoment() when every rule passes.
  requestReview?: () => unknown
  // The App Store id (numbers only), for the write-review and redeem-code links.
  appStoreId?: string
  // The install's analytics, erased with Delete my data. Defaults to ShotikAnalytics once it is initialized.
  analytics?: ErasableAnalytics | null
}

export interface SupportState {
  status: Status
  userId: string | null
  conversations: Conversation[]
  messages: Record<string, Message[]>
  unread: number
  unreadBy: Record<string, number>
  open: boolean
  activeConversationId: string | null
  error: string | null
  // Who is typing in each conversation right now (the AI drafting or the founder in Shotik).
  typing: Record<string, Typing>
  // AI-drafted replies: allowed, refused ("only a person"), or not asked yet (null).
  aiConsent: boolean | null
  subscription: Subscription | null
  widget: WidgetConfig | null
  // The friction chip to show now, or null.
  friction: Friction | null
}

interface QueueItem {
  localId: string
  conversationId: string
  body: string
  createdAt: number
  attempts: number
  attachments?: (LocalAttachment & { remote?: Attachment })[]
  trigger?: Trigger
}

// Receipt for one of your messages: sending -> sent -> delivered (reached Shotik) -> seen (the founder read it).
// queued = waiting to send: offline, or the last attempt hit a network error, 5xx or 429 (it goes out on its own).
export function receiptOf(m: Message, list: Message[], conv: Conversation | undefined, offline = false): Receipt | null {
  if (m.author !== 'user') return null
  if (m.pending === 'failed') return 'failed'
  if (m.pending) return offline || m.pending === 'waiting' ? 'queued' : 'sending'
  const unseen = conv?.founderUnread ?? null
  if (unseen !== null) {
    const mine = list.filter((x) => x.author === 'user' && !x.pending)
    if (mine.indexOf(m) < mine.length - unseen) return 'seen'
  }
  return m.deliveredAt ? 'delivered' : 'sent'
}

// The conversation a support push opens. Takes the push data { conversationId, messageId } or anything holding it (an
// expo-notifications response, its content.data, or a native APNs payload under trigger.payload).
export function notificationConversation(x: unknown, depth = 0): string | null {
  if (!x || typeof x !== 'object' || depth > 5) return null
  const id = (x as Record<string, unknown>)['conversationId']
  if (typeof id === 'string' && id) return id
  for (const v of Object.values(x)) {
    const found = notificationConversation(v, depth + 1)
    if (found) return found
  }
  return null
}

export const attachmentsOf = (m: Message): (Partial<Attachment> & { uri?: string })[] => (Array.isArray(m.meta?.['attachments']) ? (m.meta['attachments'] as Attachment[]) : [])

interface Session {
  userToken: string
  userId: string
  externalId: string | null
}

export class HttpError extends Error {
  status: number
  // ms the server asked to wait (Retry-After on 429 / 503), capped at 1 h.
  retryAfter?: number
  constructor(status: number, message: string, retryAfter?: number) {
    super(message)
    this.status = status
    this.retryAfter = retryAfter
  }
}

const K = { anon: 'shotik.support.anon', session: 'shotik.support.session', queue: 'shotik.support.queue', read: 'shotik.support.read', push: 'shotik.support.push', consent: 'shotik.support.aiConsent', review: 'shotik.support.review', erase: 'shotik.support.erase' }
const DAY = 86_400_000
const FRICTION_N = 3
const FRICTION_QUIET_MS = 7 * DAY

// Review prompt ledger, kept on the device (PROTOCOL.md §3.11).
interface ReviewLedger {
  installAt: number
  counts: Record<string, number>
  prompts: number[]
  versions: string[]
  frictionAt: number
  refundOrCancelAt: number
  frictionDismissedAt: number
}
const LOCAL_CONV = 'local_conv_'

export function memoryStorage(): KeyValueStorage {
  const m = new Map<string, string>()
  return {
    get: async (k) => m.get(k) ?? null,
    set: async (k, v) => void m.set(k, v),
    remove: async (k) => void m.delete(k)
  }
}

const isReactNative = () => typeof navigator !== 'undefined' && (navigator as { product?: string }).product === 'ReactNative'

function localId(prefix: string): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}

export class SupportClient {
  readonly config: SupportConfig
  private storage: KeyValueStorage
  private listeners = new Set<(s: SupportState) => void>()
  private state: SupportState = { status: 'idle', userId: null, conversations: [], messages: {}, unread: 0, unreadBy: {}, open: false, activeConversationId: null, error: null, typing: {}, aiConsent: null, subscription: null, widget: null, friction: null }
  private subscriptionSet = false
  private ledger: ReviewLedger = { installAt: Date.now(), counts: {}, prompts: [], versions: [], frictionAt: 0, refundOrCancelAt: 0, frictionDismissedAt: 0 }
  private session_ = { friction: false, chipShown: false, counts: new Map<string, number>() }
  private pendingTrigger: Trigger | null = null
  private offerShown: CancelReason | null = null
  private eraseTimer: ReturnType<typeof setTimeout> | null = null
  private eraseStep = 0
  private typingTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private session: Session | null = null
  private anonId: string | null = null
  private user: UserInfo = {}
  private queue: QueueItem[] = []
  private readAt: Record<string, number> = {}
  private pushToken: { token: string; platform: string } | null = null
  private ws: WebSocket | null = null
  private backoffStep = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private ping: ReturnType<typeof setInterval> | null = null
  private flushing: Promise<void> | null = null
  private identifying: Promise<void> | null = null
  private loaded: Promise<void> | null = null
  private full = new Set<string>()
  private stopped = false
  private retryAt = 0
  // The base URL requests go to; null when nothing may be sent (no serverUrl, or plain http to a public host in a release build).
  readonly base: string | null

  constructor(config: SupportConfig) {
    this.base = serverBase(config.serverUrl, !releaseBuild())
    this.config = { ...config, serverUrl: serverUrlOf(config.serverUrl) }
    this.storage = config.storage ?? memoryStorage()
  }

  getState = (): SupportState => this.state

  subscribe = (fn: (s: SupportState) => void): (() => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private set(p: Partial<SupportState>): void {
    const next = { ...this.state, ...p }
    next.unreadBy = this.countUnread(next)
    next.unread = Object.values(next.unreadBy).reduce((a, b) => a + b, 0)
    this.state = next
    for (const fn of this.listeners) fn(next)
  }

  private countUnread(s: SupportState): Record<string, number> {
    const out: Record<string, number> = {}
    for (const c of s.conversations) {
      const seen = this.readAt[c.id] ?? 0
      const msgs = s.messages[c.id]
      const n = msgs ? msgs.filter((m) => m.author !== 'user' && m.createdAt > seen).length : c.lastAuthor && c.lastAuthor !== 'user' && c.lastMessageAt > seen ? 1 : 0
      if (n) out[c.id] = n
    }
    return out
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      const [anon, session, queue, read, push, consent, review] = await Promise.all([K.anon, K.session, K.queue, K.read, K.push, K.consent, K.review].map((k) => this.storage.get(k).catch(() => null)))
      const aiConsent = consent === 'true' ? true : consent === 'false' ? false : (this.config.aiConsent ?? null)
      if (aiConsent !== this.state.aiConsent) this.set({ aiConsent })
      if (review) this.ledger = { ...this.ledger, ...(JSON.parse(review) as Partial<ReviewLedger>) }
      else this.persist(K.review, this.ledger)
      this.anonId = anon ?? localId('anon_')
      if (!anon) await this.storage.set(K.anon, this.anonId).catch(() => {})
      this.session = session ? (JSON.parse(session) as Session) : null
      this.queue = queue ? (JSON.parse(queue) as QueueItem[]) : []
      this.readAt = read ? (JSON.parse(read) as Record<string, number>) : {}
      this.pushToken = push ? (JSON.parse(push) as { token: string; platform: string }) : null
      if (this.queue.length) {
        const messages = { ...this.state.messages }
        for (const q of this.queue) messages[q.conversationId] = [...(messages[q.conversationId] ?? []), this.optimistic(q, q.attempts ? 'waiting' : 'sending')]
        this.set({ messages, conversations: this.withLocalConversations(this.state.conversations, messages) })
      }
      if ((await this.erasing()).length) void this.flushErase()
    })()
    return this.loaded
  }

  private persist(key: string, value: unknown): void {
    this.storage.set(key, JSON.stringify(value)).catch(() => {})
  }

  async request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const form = typeof FormData !== 'undefined' && body instanceof FormData
    const headers: Record<string, string> = { 'x-shotik-key': this.config.appKey }
    if (!form) headers['content-type'] = 'application/json'
    if (this.session) headers['x-shotik-user'] = this.session.userToken
    if (this.base === null) throw new Error('no usable serverUrl')
    const wait = this.retryAt - Date.now()
    if (wait > 0) throw new HttpError(429, 'retry later', wait)
    const url = this.base + path
    // Expo replaces the global fetch with one that can't send React Native's { uri, type, name } file parts, so uploads
    // go through XMLHttpRequest, which uses React Native's own networking.
    const res: { status: number; text: string; retry?: string | null } =
      form && isReactNative()
        ? await new Promise((resolve, reject) => {
            const x = new XMLHttpRequest()
            x.open(method, url)
            for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v)
            x.onload = () => resolve({ status: x.status, text: x.responseText, retry: x.getResponseHeader('retry-after') })
            x.onerror = () => reject(new TypeError('Network request failed'))
            x.send(body as FormData)
          })
        : await fetch(url, { method, headers, body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body) }).then(async (r) => ({ status: r.status, text: await r.text().catch(() => ''), retry: r.headers?.get?.('retry-after') }))
    const retry = res.status === 429 || res.status === 503 ? retryAfterMs(res.retry) : undefined
    if (retry) this.retryAt = Date.now() + retry
    let json = {} as T & { error?: string }
    try {
      json = JSON.parse(res.text)
    } catch {}
    if (res.status < 200 || res.status >= 300) throw new HttpError(res.status, json.error ?? 'HTTP ' + res.status, retry)
    return json
  }

  // Identify the app user. Without a userId the persisted anonymous id is used; with one, the anonymous user's
  // conversations move to the signed-in user on the server.
  identify(user: UserInfo = {}): Promise<void> {
    this.user = { ...this.user, ...user }
    const run = async () => {
      await this.load()
      this.set({ status: this.state.status === 'live' ? 'live' : 'identifying', error: null })
      const device = await Promise.resolve(this.config.device?.()).catch(() => undefined)
      this.platform = device?.platform?.toLowerCase() ?? null
      const r = await this.request<{ user: { id: string }; userToken: string; conversations: Conversation[] }>('POST', '/support/v1/identify', {
        anonymousId: this.anonId,
        userId: this.user.userId,
        name: this.user.name,
        email: this.user.email,
        attributes: this.user.attributes,
        device: device ?? undefined,
        appVersion: device?.appVersion ? device.appVersion + (device.build ? ' (' + device.build + ')' : '') : undefined,
        locale: device?.locale,
        aiConsent: this.state.aiConsent ?? undefined,
        subscription: this.subscriptionSet ? this.state.subscription : undefined,
        capabilities: this.capabilities()
      })
      const changed = this.session?.userId !== r.user.id
      this.session = { userToken: r.userToken, userId: r.user.id, externalId: this.user.userId ?? null }
      this.persist(K.session, this.session)
      this.set({ userId: r.user.id, conversations: this.withLocalConversations(r.conversations) })
      if (this.pushToken) await this.sendPushToken().catch(() => {})
      if (changed || !this.ws) this.connect(true)
      this.scheduleFlush(0)
      this.loadWidget().catch(() => {})
    }
    const p = (this.identifying ?? Promise.resolve()).then(run, run)
    this.identifying = p.catch((e: Error) => {
      if (this.base === null || (e instanceof HttpError && e.status === 401)) return this.set({ status: 'error', error: e.message })
      this.set({ status: 'offline', error: e.message })
      this.scheduleReconnect(e instanceof HttpError ? e.retryAfter : undefined)
    })
    return p
  }

  // Identify anonymously unless the app already did.
  ensureIdentified(): Promise<void> {
    return this.identifying ? this.identifying : this.identify()
  }

  // AI-drafted replies (Apple 5.1.2(i)): true lets the founder's AI draft answers, false keeps the chat person-only.
  setAiConsent(allowed: boolean): Promise<void> {
    this.storage.set(K.consent, String(allowed)).catch(() => {})
    this.set({ aiConsent: allowed })
    return this.session ? this.identify() : Promise.resolve()
  }

  // The subscription the founder sees next to the chat and the widget's Subscription screen shows (null: none).
  setSubscription(sub: Subscription | null): Promise<void> {
    this.subscriptionSet = true
    this.set({ subscription: sub })
    return this.session ? this.identify() : Promise.resolve()
  }

  private async loadWidget(): Promise<void> {
    const w = await this.request<WidgetConfig>('GET', '/support/v1/config')
    this.set({ widget: w })
  }

  // Reports what the user did in the widget; with a conversation it shows in the founder's timeline. Best effort.
  track(kind: SupportEventKind, data: Record<string, string | number | boolean> = {}, conversationId?: string | null): void {
    if (kind === 'refund_requested' || kind === 'cancel_continued') this.ledgerSet({ refundOrCancelAt: Date.now() })
    if (kind === 'offer_shown') this.offerShown = data['reason'] as CancelReason
    if (kind === 'offer_shown' && this.state.widget) this.set({ widget: { ...this.state.widget, offers: {}, offerEligible: false } })
    this.ensureIdentified()
      .then(() => this.request('POST', '/support/v1/events', { kind, data, conversationId: conversationId && !conversationId.startsWith(LOCAL_CONV) ? conversationId : undefined }))
      .catch(() => {})
  }

  private handles(kind: ActionKind): boolean {
    const h = this.config.onAction
    return !!h && (!h.kinds || h.kinds.includes(kind))
  }

  // Whether an action can do anything here: a handler for its kind, or a store URL fallback the app can open.
  canRun(kind: ActionKind, value?: string | null): boolean {
    return this.handles(kind) || (!!this.config.openUrl && !!this.fallbackUrl({ kind, value }))
  }

  // The action kinds this install can run (sent on identify), so replies offer only buttons that work here.
  capabilities(): ActionKind[] {
    return ACTION_KINDS.filter((k) => this.canRun(k, k === 'open_url' ? 'https://shotik.app' : k === 'redeem_code' ? 'CODE' : undefined))
  }

  // Runs an action from a message: the handler for its kind, else the store URL fallbacks. The founder sees the outcome.
  async runAction(action: SupportAction, conversationId?: string | null): Promise<ActionResult> {
    let result: ActionResult = 'failed'
    try {
      const handled = this.handles(action.kind)
      const r = handled ? await this.config.onAction!(action, this) : undefined
      result = r ?? (handled && action.kind === 'custom' ? 'done' : this.openFallback(action))
    } catch {
      result = 'failed'
    }
    this.track('action', { actionId: action.id, action: action.kind, label: action.label, result }, conversationId)
    return result
  }

  // The store pages that do the job when the host has no handler (iOS first; Android goes to Play's subscriptions).
  fallbackUrl(action: Pick<SupportAction, 'kind' | 'value'>): string | null {
    const android = this.platform === 'android'
    const id = this.config.appStoreId
    switch (action.kind) {
      case 'manage_subscription':
        return android ? 'https://play.google.com/store/account/subscriptions' : 'https://apps.apple.com/account/subscriptions'
      case 'request_refund':
        return android ? null : 'https://reportaproblem.apple.com'
      case 'redeem_code':
        return !android && id && action.value ? 'https://apps.apple.com/redeem?ctx=offercodes&id=' + id + '&code=' + encodeURIComponent(action.value) : null
      case 'write_review':
        return !android && id ? 'https://apps.apple.com/app/id' + id + '?action=write-review' : null
      case 'open_url':
        return action.value && /^https:\/\//.test(action.value) ? action.value : null
      default:
        return null
    }
  }

  private openFallback(action: SupportAction): ActionResult {
    const url = this.fallbackUrl(action)
    if (!url || !this.config.openUrl) return 'failed'
    this.config.openUrl(url)
    return 'done'
  }

  // "Did this help?" on a resolved conversation (CSAT): 1 or -1 and an optional line.
  async rate(conversationId: string, score: 1 | -1, comment?: string): Promise<void> {
    this.set({ conversations: this.state.conversations.map((c) => (c.id === conversationId ? { ...c, csat: score } : c)) })
    await this.request('POST', '/support/v1/conversations/' + conversationId + '/rating', { score, comment })
  }

  // A success moment in the app (a goal reached, a streak, a finished lesson). Asks the store's review prompt only when
  // the founder's rules pass: enough of this moment, days since install, not yet in this version, under the yearly cap,
  // and no friction in this session or the quiet days after friction, a refund or a cancel. Returns whether it asked.
  async reviewMoment(name: string): Promise<boolean> {
    await this.load()
    const counts = { ...this.ledger.counts, [name]: (this.ledger.counts[name] ?? 0) + 1 }
    this.ledgerSet({ counts })
    const rules = this.state.widget?.review
    const need = rules?.moments[name]
    if (!rules || !need || !this.config.requestReview) return false
    const now = Date.now()
    const version = (await Promise.resolve(this.config.device?.()).catch(() => undefined))?.appVersion ?? ''
    const ok =
      counts[name]! >= need &&
      now - this.ledger.installAt >= rules.minDaysSinceInstall * DAY &&
      !this.ledger.versions.includes(version) &&
      this.ledger.prompts.filter((t) => now - t < 365 * DAY).length < rules.maxPerYear &&
      !this.session_.friction &&
      now - this.ledger.frictionAt >= rules.quietDaysAfterFriction * DAY &&
      now - this.ledger.refundOrCancelAt >= rules.quietDaysAfterRefundOrCancel * DAY
    if (!ok) return false
    this.ledgerSet({ prompts: [...this.ledger.prompts, now].slice(-10), versions: [...this.ledger.versions, version].slice(-20) })
    await Promise.resolve(this.config.requestReview()).catch(() => {})
    this.track('review_prompt', { moment: name, version })
    return true
  }

  // Friction from the app (analytics onEvent, or the host directly): a failed purchase opens the help chip at once;
  // rage taps on one element or the same error three times in a session do too. Once per session, never on quiet screens,
  // and not for a week after the user tapped "Not now".
  friction(f: Friction): void {
    const now = Date.now()
    this.session_.friction = true
    this.ledgerSet({ frictionAt: now })
    const key = f.kind + '|' + (f.element ?? '') + '|' + (f.kind === 'rage' ? '' : (f.screen ?? ''))
    const n = (this.session_.counts.get(key) ?? 0) + 1
    this.session_.counts.set(key, n)
    if (n < (f.kind === 'error' ? FRICTION_N : 1)) return
    if (this.session_.chipShown || now - this.ledger.frictionDismissedAt < FRICTION_QUIET_MS) return
    if (f.screen && this.state.widget?.quietScreens.includes(f.screen)) return
    this.session_.chipShown = true
    this.set({ friction: f })
    this.track('friction_shown', { friction: f.kind, screen: f.screen ?? '', element: f.element ?? '' })
  }

  // The user tapped the chip: the next message starts a conversation that carries what happened.
  openFriction(): void {
    const f = this.state.friction
    if (!f) return
    this.pendingTrigger = f
    this.track('friction_opened', { friction: f.kind })
    this.set({ friction: null, open: true, activeConversationId: null })
  }

  // The user took the save offer for this cancel reason: the widget opens on a new conversation that goes to the founder.
  // Showing the offer empties widget.offers for the cooldown, so the reason shown on screen still counts.
  askForOffer(reason: CancelReason): void {
    if (!this.state.widget?.offers[reason] && this.offerShown !== reason) return
    this.pendingTrigger = { kind: 'offer', element: reason }
    this.track('offer_accepted', { reason })
    this.set({ open: true, activeConversationId: null })
  }

  dismissFriction(): void {
    if (!this.state.friction) return
    this.ledgerSet({ frictionDismissedAt: Date.now() })
    this.track('friction_dismissed', { friction: this.state.friction.kind })
    this.set({ friction: null })
  }

  private ledgerSet(p: Partial<ReviewLedger>): void {
    this.ledger = { ...this.ledger, ...p }
    this.persist(K.review, this.ledger)
  }

  private platform: string | null = null

  async setPushToken(token: string | null, platform = 'ios'): Promise<void> {
    await this.load()
    this.pushToken = token ? { token, platform } : null
    this.persist(K.push, this.pushToken)
    if (this.session) await this.sendPushToken()
  }

  private sendPushToken(): Promise<unknown> {
    return this.request('POST', '/support/v1/push-token', this.pushToken ?? { token: null })
  }

  open(conversationId?: string | null): void {
    this.set({ open: true, activeConversationId: conversationId === undefined ? this.state.activeConversationId : conversationId })
    if (conversationId) this.select(conversationId)
  }

  close(): void {
    this.set({ open: false })
  }

  // Show one thread (or the list with null), load its messages and mark it read.
  select(conversationId: string | null): void {
    this.set({ activeConversationId: conversationId })
    if (!conversationId) return
    this.markRead(conversationId)
    if (!conversationId.startsWith(LOCAL_CONV)) this.loadMessages(conversationId).catch(() => {})
  }

  markRead(conversationId: string): void {
    const msgs = this.state.messages[conversationId] ?? []
    const conv = this.state.conversations.find((c) => c.id === conversationId)
    this.readAt[conversationId] = Math.max(conv?.lastMessageAt ?? 0, ...msgs.filter((m) => !m.pending).map((m) => m.createdAt))
    this.persist(K.read, this.readAt)
    this.set({})
    if (!conversationId.startsWith(LOCAL_CONV) && this.state.userId) this.request('POST', '/support/v1/conversations/' + conversationId + '/read', {}).catch(() => {})
  }

  async loadMessages(conversationId: string): Promise<Message[]> {
    const have = (this.state.messages[conversationId] ?? []).filter((m) => !m.pending)
    const after = this.full.has(conversationId) && have.length ? have[have.length - 1].createdAt - 1 : 0
    const r = await this.request<{ messages: Message[] }>('GET', '/support/v1/conversations/' + conversationId + '/messages?after=' + after)
    this.full.add(conversationId)
    this.mergeMessages(conversationId, r.messages)
    if (this.state.open && this.state.activeConversationId === conversationId) this.markRead(conversationId)
    return this.state.messages[conversationId] ?? []
  }

  // Send a message. Without a conversation id (or with a local one) a new conversation is started. The message shows
  // at once; the queue delivers it now or once the server is reachable again.
  send(body: string, conversationId?: string | null, attachments: LocalAttachment[] = []): Message | null {
    const text = body.trim()
    if (!text && !attachments.length) return null
    const convId = conversationId || this.state.activeConversationId || LOCAL_CONV + localId('')
    const trigger = convId.startsWith(LOCAL_CONV) && this.pendingTrigger ? this.pendingTrigger : null
    this.pendingTrigger = null
    const item: QueueItem = { localId: localId('local_'), conversationId: convId, body: text, createdAt: Date.now(), attempts: 0, ...(attachments.length ? { attachments: attachments.slice(0, 4) } : {}), ...(trigger ? { trigger } : {}) }
    this.queue.push(item)
    this.persist(K.queue, this.queue)
    const msg = this.optimistic(item, 'sending')
    const messages = { ...this.state.messages, [convId]: [...(this.state.messages[convId] ?? []), msg] }
    this.set({
      messages,
      conversations: this.withLocalConversations(this.state.conversations, messages),
      activeConversationId: this.state.open ? convId : this.state.activeConversationId
    })
    this.scheduleFlush(0)
    return msg
  }

  // Retry a failed message now.
  retry(localMessageId: string): void {
    let item = this.queue.find((q) => q.localId === localMessageId)
    if (!item) {
      const m = Object.values(this.state.messages).flat().find((x) => x.localId === localMessageId && x.pending === 'failed')
      if (!m) return
      const atts = attachmentsOf(m).filter((a) => a.uri).map((a) => ({ uri: a.uri!, type: a.type, width: a.width ?? undefined, height: a.height ?? undefined }))
      item = { localId: localMessageId, conversationId: m.conversationId, body: m.body, createdAt: m.createdAt, attempts: 0, ...(atts.length ? { attachments: atts } : {}) }
      this.queue.push(item)
      this.persist(K.queue, this.queue)
    }
    item.attempts = 0
    this.markPending(item, 'sending')
    this.scheduleFlush(0)
  }

  get pendingCount(): number {
    return this.queue.length
  }

  // Deliver queued messages in order. Network errors, 5xx and 429 keep them queued as 'waiting' with backoff; another 4xx
  // fails the message.
  flush(): Promise<void> {
    this.flushing ??= (async () => {
      try {
        await this.load()
        if (!this.session || this.base === null) return
        while (this.queue.length && !this.stopped) {
          const item = this.queue[0]
          try {
            await this.deliver(item)
            this.queue.shift()
            this.persist(K.queue, this.queue)
          } catch (e) {
            const status = e instanceof HttpError ? e.status : 0
            if (status === 401) {
              this.session = null
              this.identify().catch(() => {})
              return
            }
            if (status >= 400 && status < 500 && status !== 429) {
              this.queue.shift()
              this.persist(K.queue, this.queue)
              this.markPending(item, 'failed')
              continue
            }
            item.attempts++
            this.persist(K.queue, this.queue)
            this.markPending(item, 'waiting')
            this.set({ status: this.ws ? this.state.status : 'offline', error: (e as Error).message })
            this.scheduleFlush(Math.max(Math.min(30_000, 500 * 2 ** item.attempts), e instanceof HttpError ? (e.retryAfter ?? 0) : 0))
            return
          }
        }
      } finally {
        this.flushing = null
      }
    })()
    return this.flushing
  }

  private scheduleFlush(ms: number): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush().catch(() => {})
    }, ms)
  }

  // Uploads each picked image once (the result is kept on the queue item, so a retry does not upload again).
  private async upload(item: QueueItem): Promise<Attachment[]> {
    const out: Attachment[] = []
    for (const a of item.attachments ?? []) {
      if (!a.remote) {
        const form = new FormData()
        const type = a.type ?? 'image/jpeg'
        const name = a.name ?? 'image.' + (type.split('/')[1] ?? 'jpg')
        if (isReactNative()) form.append('file', { uri: a.uri, type, name } as unknown as Blob)
        else form.append('file', new Blob([await (await fetch(a.uri)).arrayBuffer()], { type }), name)
        if (a.width) form.append('width', String(a.width))
        if (a.height) form.append('height', String(a.height))
        a.remote = (await this.request<{ attachment: Attachment }>('POST', '/support/v1/attachments', form)).attachment
        this.persist(K.queue, this.queue)
      }
      out.push(a.remote)
    }
    return out
  }

  // A server path (attachment) as a full URL.
  url(path: string): string {
    return /^[a-z]+:/i.test(path) ? path : (this.base ?? '') + path
  }

  // "Talk to a person": the conversation goes to the founder's Needs-human list and the AI stops answering it.
  async handoff(conversationId: string): Promise<void> {
    if (conversationId.startsWith(LOCAL_CONV)) return
    const r = await this.request<{ conversation: Conversation }>('POST', '/support/v1/conversations/' + conversationId + '/handoff', {})
    this.upsertConversation(r.conversation)
    this.loadMessages(conversationId).catch(() => {})
  }

  private setTyping(conversationId: string, who: Typing | null, ttl = 0): void {
    const t = this.typingTimers.get(conversationId)
    if (t) clearTimeout(t)
    this.typingTimers.delete(conversationId)
    const typing = { ...this.state.typing }
    if (who && ttl > 0) {
      typing[conversationId] = who
      this.typingTimers.set(conversationId, setTimeout(() => this.setTyping(conversationId, null), ttl))
    } else {
      if (!typing[conversationId]) return
      delete typing[conversationId]
    }
    this.set({ typing })
  }

  private async deliver(item: QueueItem): Promise<void> {
    const meta: Record<string, unknown> = { localId: item.localId }
    if (item.attachments?.length) meta['attachments'] = (await this.upload(item)).map((a) => ({ id: a.id }))
    if (item.trigger) meta['trigger'] = item.trigger
    if (item.conversationId.startsWith(LOCAL_CONV)) {
      const r = await this.request<{ conversation: Conversation; message: Message }>('POST', '/support/v1/conversations', { body: item.body, meta })
      this.remapConversation(item.conversationId, r.conversation)
      this.mergeMessages(r.conversation.id, [r.message])
      return
    }
    const r = await this.request<{ message: Message }>('POST', '/support/v1/conversations/' + item.conversationId + '/messages', { body: item.body, meta })
    this.mergeMessages(item.conversationId, [r.message])
  }

  private remapConversation(from: string, conv: Conversation): void {
    for (const q of this.queue) if (q.conversationId === from) q.conversationId = conv.id
    this.persist(K.queue, this.queue)
    const messages = { ...this.state.messages }
    messages[conv.id] = (messages[from] ?? []).map((m) => ({ ...m, conversationId: conv.id }))
    delete messages[from]
    this.full.add(conv.id)
    this.readAt[conv.id] = conv.lastMessageAt
    const conversations = this.state.conversations.filter((c) => c.id !== from && c.id !== conv.id)
    this.set({ messages, conversations: this.sortConvs([conv, ...conversations]), activeConversationId: this.state.activeConversationId === from ? conv.id : this.state.activeConversationId })
  }

  private optimistic(q: QueueItem, pending: NonNullable<Message['pending']>): Message {
    const meta = q.attachments?.length ? { attachments: q.attachments.map((a) => ({ uri: a.uri, width: a.width ?? null, height: a.height ?? null, type: a.type ?? 'image/jpeg' })) } : null
    return { id: q.localId, localId: q.localId, conversationId: q.conversationId, author: 'user', body: q.body, createdAt: q.createdAt, pending, meta }
  }

  private markPending(item: QueueItem, pending: NonNullable<Message['pending']>): void {
    const list = this.state.messages[item.conversationId] ?? []
    this.set({ messages: { ...this.state.messages, [item.conversationId]: list.map((m) => (m.localId === item.localId ? { ...m, pending } : m)) } })
  }

  private withLocalConversations(server: Conversation[], messages = this.state.messages): Conversation[] {
    const local = Object.keys(messages)
      .filter((id) => id.startsWith(LOCAL_CONV) && !server.some((c) => c.id === id))
      .map((id): Conversation => {
        const msgs = messages[id]
        const last = msgs[msgs.length - 1]
        return { id, status: 'open', subject: msgs[0]?.body.slice(0, 80) ?? null, lastMessageAt: last?.createdAt ?? Date.now(), lastPreview: last?.body ?? null, lastAuthor: 'user', createdAt: msgs[0]?.createdAt ?? Date.now() }
      })
    return this.sortConvs([...local, ...server])
  }

  private sortConvs(list: Conversation[]): Conversation[] {
    return [...list].sort((a, b) => b.lastMessageAt - a.lastMessageAt)
  }

  private mergeMessages(conversationId: string, incoming: Message[]): void {
    if (!incoming.length) return
    const list = [...(this.state.messages[conversationId] ?? [])]
    for (const m of incoming) {
      const lid = typeof m.meta?.['localId'] === 'string' ? (m.meta['localId'] as string) : null
      const at = list.findIndex((x) => x.id === m.id || (lid !== null && x.localId === lid))
      const msg: Message = { ...m, ...(lid ? { localId: lid } : {}) }
      const local = at >= 0 ? attachmentsOf(list[at]) : []
      if (local.some((a) => a.uri)) msg.meta = { ...msg.meta, attachments: attachmentsOf(msg).map((a, i) => ({ ...a, uri: local[i]?.uri })) }
      if (at >= 0) list[at] = msg
      else list.push(msg)
    }
    list.sort((a, b) => a.createdAt - b.createdAt)
    this.set({ messages: { ...this.state.messages, [conversationId]: list } })
  }

  private upsertConversation(conv: Conversation): void {
    this.set({ conversations: this.sortConvs([conv, ...this.state.conversations.filter((c) => c.id !== conv.id)]) })
  }

  // Catch up after a reconnect or when the app comes to the foreground.
  async pull(): Promise<void> {
    if (!this.session) return
    const r = await this.request<{ conversations: Conversation[] }>('GET', '/support/v1/conversations')
    this.set({ conversations: this.withLocalConversations(r.conversations) })
    const ids = new Set(Object.keys(this.state.messages).filter((id) => !id.startsWith(LOCAL_CONV)))
    if (this.state.activeConversationId && !this.state.activeConversationId.startsWith(LOCAL_CONV)) ids.add(this.state.activeConversationId)
    await Promise.all([...ids].map((id) => this.loadMessages(id).catch(() => [])))
  }

  // App came back to the foreground: reconnect now, deliver the queue and fetch what was missed.
  foreground(): void {
    if (this.stopped || !this.session) {
      if (!this.stopped && this.state.status !== 'identifying') this.identify().catch(() => {})
      return
    }
    if (!this.ws) this.connect(true)
    else this.pull().catch(() => {})
    this.scheduleFlush(0)
    if (this.eraseTimer) void this.flushErase()
  }

  private connect(resetBackoff = false): void {
    if (this.stopped || !this.session || this.base === null) return
    if (resetBackoff) this.backoffStep = 0
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
    const old = this.ws
    this.ws = null
    old?.close()
    const url = this.base.replace(/^http/, 'ws') + '/support/v1/stream?key=' + encodeURIComponent(this.config.appKey) + '&user=' + encodeURIComponent(this.session.userToken)
    let ws: WebSocket
    try {
      ws = new WebSocket(url)
    } catch (e) {
      this.set({ status: 'offline', error: (e as Error).message })
      return this.scheduleReconnect()
    }
    this.ws = ws
    if (this.state.status !== 'live') this.set({ status: 'connecting' })
    ws.onmessage = (ev) => {
      if (this.ws !== ws || ev.data === 'pong') return
      let m: { t: string; message?: Message; conversation?: Conversation; conversationId?: string; who?: Typing; ttl?: number }
      try {
        m = JSON.parse(String(ev.data))
      } catch {
        return
      }
      if (m.t === 'ready') {
        this.backoffStep = 0
        this.set({ status: 'live', error: null })
        if (this.ping) clearInterval(this.ping)
        this.ping = setInterval(() => ws.readyState === 1 && ws.send('ping'), 25_000)
        this.pull().catch(() => {})
        this.scheduleFlush(0)
      } else if (m.t === 'typing' && m.conversationId) {
        this.setTyping(m.conversationId, m.who ?? 'founder', m.ttl ?? 0)
      } else if (m.t === 'message' && m.message) {
        if (m.message.author !== 'user') this.setTyping(m.message.conversationId, null)
        this.mergeMessages(m.message.conversationId, [m.message])
        const conv = this.state.conversations.find((c) => c.id === m.message!.conversationId)
        if (conv) this.upsertConversation({ ...conv, lastMessageAt: Math.max(conv.lastMessageAt, m.message.createdAt), lastPreview: m.message.body.slice(0, 140), lastAuthor: m.message.author })
        if (this.state.open && this.state.activeConversationId === m.message.conversationId) this.markRead(m.message.conversationId)
      } else if (m.t === 'conversation' && m.conversation) {
        this.upsertConversation(m.conversation)
      }
    }
    ws.onclose = (ev) => {
      if (this.ws !== ws) return
      this.ws = null
      if (this.ping) clearInterval(this.ping)
      this.ping = null
      if (this.stopped) return
      if (ev.code === 4003) {
        this.session = null
        this.set({ status: 'error', error: 'unauthorized' })
        return void this.identify().catch(() => {})
      }
      this.set({ status: 'offline' })
      this.scheduleReconnect()
    }
    ws.onerror = () => {
      if (this.ws === ws) this.set({ error: 'cannot reach ' + this.config.serverUrl })
    }
  }

  private scheduleReconnect(min = 0): void {
    if (this.stopped || this.reconnectTimer) return
    const delay = Math.max(min, Math.min(30_000, 500 * 2 ** this.backoffStep++) * (0.8 + Math.random() * 0.4))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.session) this.connect()
      else this.identify().catch(() => {})
    }, delay)
  }

  get reconnectAttempts(): number {
    return this.backoffStep
  }

  // Drop the live socket without stopping (tests, and the app going to the background).
  disconnect(): void {
    const ws = this.ws
    this.ws = null
    if (this.ping) clearInterval(this.ping)
    this.ping = null
    ws?.close()
    if (!this.stopped) this.set({ status: 'offline' })
  }

  stop(): void {
    this.stopped = true
    for (const t of [this.reconnectTimer, this.flushTimer, this.eraseTimer, ...this.typingTimers.values()]) if (t) clearTimeout(t)
    this.typingTimers.clear()
    this.reconnectTimer = this.flushTimer = this.eraseTimer = null
    this.disconnect()
    this.set({ status: 'idle' })
  }

  // Delete my data (Apple 5.1.1(v), GDPR erase; PROTOCOL.md §3.13). The device forgets at once: conversations, queue,
  // ids, the review ledger and the install's analytics (config.analytics, else ShotikAnalytics). Then the server erases
  // what this install's support and analytics recorded. Offline, the request waits on the device and is retried with
  // backoff, after an app restart too. Resolves 'done' once the server confirmed, 'pending' while it waits to retry.
  async deleteMyData(): Promise<'done' | 'pending'> {
    await this.load()
    const token = this.session?.userToken
    if (token) {
      const list = await this.erasing()
      if (!list.includes(token)) await this.storage.set(K.erase, JSON.stringify([...list, token])).catch(() => {})
    }
    await this.reset()
    this.ledger = { installAt: Date.now(), counts: {}, prompts: [], versions: [], frictionAt: 0, refundOrCancelAt: 0, frictionDismissedAt: 0 }
    this.pushToken = null
    await Promise.all([this.storage.remove(K.review), this.storage.remove(K.push)]).catch(() => {})
    const a = this.config.analytics === undefined ? installAnalytics : this.config.analytics
    if (a && !(await a.forget().catch(() => false))) await Promise.resolve(a.reset()).catch(() => {})
    this.anonId = (await this.storage.get(K.anon).catch(() => null)) ?? this.anonId
    return this.flushErase()
  }

  private async erasing(): Promise<string[]> {
    try {
      return JSON.parse((await this.storage.get(K.erase)) ?? '[]') as string[]
    } catch {
      return []
    }
  }

  private async flushErase(): Promise<'done' | 'pending'> {
    if (this.eraseTimer) clearTimeout(this.eraseTimer)
    this.eraseTimer = null
    let left = await this.erasing()
    if (this.base === null) return left.length ? 'pending' : 'done'
    for (const token of left) {
      const status = await fetch(this.base + '/support/v1/erase', { method: 'POST', headers: { 'x-shotik-key': this.config.appKey, 'x-shotik-user': token, 'content-type': 'application/json' }, body: '{}' })
        .then((r) => r.status)
        .catch(() => 0)
      if (status === 0 || status === 429 || status >= 500) continue
      left = left.filter((t) => t !== token)
    }
    await (left.length ? this.storage.set(K.erase, JSON.stringify(left)) : this.storage.remove(K.erase)).catch(() => {})
    if (!left.length) {
      this.eraseStep = 0
      return 'done'
    }
    if (!this.stopped) {
      this.eraseTimer = setTimeout(() => void this.flushErase(), Math.min(300_000, 2_000 * 2 ** this.eraseStep++))
      ;(this.eraseTimer as { unref?: () => void }).unref?.()
    }
    return 'pending'
  }

  // Sign-out: forget the identified user and start over as a new anonymous user.
  async reset(): Promise<void> {
    await this.load()
    this.disconnect()
    this.session = null
    this.user = {}
    this.queue = []
    this.readAt = {}
    this.full.clear()
    this.anonId = localId('anon_')
    this.subscriptionSet = false
    await Promise.all([this.storage.set(K.anon, this.anonId), this.storage.remove(K.session), this.storage.remove(K.queue), this.storage.remove(K.read), this.storage.remove(K.consent)]).catch(() => {})
    this.set({ userId: null, conversations: [], messages: {}, activeConversationId: null, status: 'idle', error: null, typing: {}, aiConsent: this.config.aiConsent ?? null, subscription: null, friction: null })
  }
}
