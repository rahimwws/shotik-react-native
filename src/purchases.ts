// Built-in action handlers for the purchase library the host passes in, with no dependency on any of them: RevenueCat
// (react-native-purchases), and StoreKit, react-native-iap or expo-iap through two callbacks. combineActions puts them
// in front of the app's own onAction.

import type { ActionHandler, ActionKind, ActionResult, Subscription } from './client'

interface Entitlement {
  isActive?: boolean
  willRenew?: boolean
  periodType?: string
  productIdentifier?: string
  expirationDate?: string | null
  store?: string
  billingIssueDetectedAt?: string | null
}
export interface RevenueCatCustomerInfo {
  entitlements?: { active?: Record<string, Entitlement>; all?: Record<string, Entitlement> }
}
export interface RevenueCatPurchases {
  restorePurchases(): Promise<RevenueCatCustomerInfo>
  showManageSubscriptions?(): Promise<unknown>
}

export interface StoreKitActionsOptions {
  // Restores purchases (StoreKit AppStore.sync, react-native-iap or expo-iap restore). false: nothing to restore.
  restore: () => Promise<boolean | void>
  // Opens the system's manage-subscriptions screen; without it the App Store or Play page opens.
  manage?: () => Promise<boolean | void>
}

const cancelled = (e: unknown) => {
  const x = e as { userCancelled?: boolean; code?: unknown } | null
  return x?.userCancelled === true || /cancel/i.test(String(x?.code ?? ''))
}

const outcome = async (fn: () => Promise<boolean | void>): Promise<ActionResult> => {
  try {
    return (await fn()) === false ? 'failed' : 'done'
  } catch (e) {
    return cancelled(e) ? 'cancelled' : 'failed'
  }
}

const handler = (kinds: ActionKind[], run: ActionHandler): ActionHandler => Object.assign(run, { kinds })

const ms = (s: string | null | undefined) => (s ? Date.parse(s) || null : null)

// The subscription RevenueCat reports, as the widget and the founder see it.
export function revenueCatSubscription(info: RevenueCatCustomerInfo | null | undefined): Subscription {
  const e = Object.values(info?.entitlements?.active ?? {}).find((x) => x.isActive !== false)
  if (!e) {
    const last = Object.values(info?.entitlements?.all ?? {}).sort((a, b) => (ms(b.expirationDate) ?? 0) - (ms(a.expirationDate) ?? 0))[0]
    return last ? { status: 'expired', product: last.productIdentifier ?? null, expiresAt: ms(last.expirationDate), willRenew: false } : { status: 'none' }
  }
  const end = ms(e.expirationDate)
  const trial = e.periodType === 'TRIAL'
  return {
    status: e.billingIssueDetectedAt ? 'billing_retry' : trial ? 'trial' : 'active',
    product: e.productIdentifier ?? null,
    period: end === null ? 'lifetime' : null,
    renewsAt: e.willRenew ? end : null,
    expiresAt: end,
    trialEndsAt: trial ? end : null,
    willRenew: e.willRenew ?? null,
    store: e.store === 'APP_STORE' || e.store === 'MAC_APP_STORE' ? 'app_store' : e.store === 'PLAY_STORE' ? 'play' : e.store === 'STRIPE' ? 'stripe' : null
  }
}

// Restore runs Purchases.restorePurchases() and reports the restored subscription; Manage subscription opens RevenueCat's
// manage screen when the SDK has it, else the store page.
export function revenueCatActions(Purchases: RevenueCatPurchases): ActionHandler {
  return handler(Purchases.showManageSubscriptions ? ['restore', 'manage_subscription'] : ['restore'], async (action, client) => {
    if (action.kind === 'manage_subscription' && Purchases.showManageSubscriptions) return outcome(async () => void (await Purchases.showManageSubscriptions!()))
    if (action.kind !== 'restore') return
    return outcome(async () => {
      const sub = revenueCatSubscription(await Purchases.restorePurchases())
      await client.setSubscription(sub).catch(() => {})
      return sub.status !== 'none' && sub.status !== 'expired'
    })
  })
}

export function storeKitActions({ restore, manage }: StoreKitActionsOptions): ActionHandler {
  return handler(manage ? ['restore', 'manage_subscription'] : ['restore'], async (action) => {
    if (action.kind === 'restore') return outcome(restore)
    if (action.kind === 'manage_subscription' && manage) return outcome(manage)
  })
}

// The first handler for the action's kind that returns an outcome wins; one that returns nothing passes it on.
export function combineActions(...handlers: (ActionHandler | null | undefined | false)[]): ActionHandler {
  const list = handlers.filter((h): h is ActionHandler => !!h)
  const run: ActionHandler = async (action, client) => {
    for (const h of list) {
      if (h.kinds && !h.kinds.includes(action.kind)) continue
      const r = await h(action, client)
      if (r) return r
    }
  }
  return list.every((h) => h.kinds) ? handler([...new Set(list.flatMap((h) => [...h.kinds!]))], run) : run
}
