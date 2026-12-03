// The widget's v1.1 logic without React Native imports, so server/test runs it under plain Node: the honest cancel flow
// (PROTOCOL.md §3.10), the subscription summary, the CSAT prompt (§3.12) and action button states (§3.9).

import type { ActionResult, CancelReason, Conversation, Offer, Subscription, SupportEventKind } from './client'
import type { Copy } from './theme'
import { fill } from './theme'

export type Screen = 'sub' | 'reason' | 'offer' | 'refund'

export interface CancelFlow {
  screen: Screen | null
  reason: CancelReason | null
  // The one alternative shown in this flow (kept here: showing it empties widget.offers for the cooldown).
  offer: Offer | null
  offered: boolean
  // Where the refund screen goes back to: the subscription screen, or the reasons after "Subscribed by mistake".
  from: Screen | null
}

export const startFlow: CancelFlow = { screen: null, reason: null, offer: null, offered: false, from: null }

export const cancelReasons: CancelReason[] = ['too_expensive', 'not_using', 'bug', 'mistake', 'other']

export type FlowEvent =
  | { type: 'open' }
  | { type: 'cancel' }
  | { type: 'refund' }
  // A reason, or null for Skip.
  | { type: 'pick'; reason: CancelReason | null }
  | { type: 'store' }
  | { type: 'accept' }
  | { type: 'continue' }
  | { type: 'requestRefund' }
  | { type: 'back' }

// What the widget runs after a step: a store action, or askForOffer (which posts offer_accepted itself).
export type FlowRun = 'manage_subscription' | 'request_refund' | 'offer' | null

export interface FlowStep {
  flow: CancelFlow
  track: [SupportEventKind, Record<string, string>][]
  run: FlowRun
}

export function stepFlow(f: CancelFlow, e: FlowEvent, offers: Partial<Record<CancelReason, Offer>>): FlowStep {
  const to = (p: Partial<CancelFlow>, track: FlowStep['track'] = [], run: FlowRun = null): FlowStep => ({ flow: { ...f, ...p }, track, run })
  const toStore: FlowStep['track'] = [['cancel_continued', {}]]
  switch (e.type) {
    case 'open':
      return to({ screen: 'sub', from: null })
    case 'cancel':
      return to({ screen: 'reason', reason: null }, [['cancel_started', {}]])
    case 'refund':
      return to({ screen: 'refund', from: f.screen ?? 'sub' }, [['refund_help', {}]])
    case 'pick': {
      const r = e.reason
      const said: FlowStep['track'] = r ? [['cancel_reason', { reason: r }]] : []
      if (r === 'mistake') return to({ reason: r, screen: 'refund', from: 'reason' }, [...said, ['refund_help', {}]])
      const offer = r && !f.offered ? offers[r] : undefined
      if (r && offer) return to({ reason: r, screen: 'offer', offer, offered: true }, [...said, ['offer_shown', { reason: r }]])
      return to({ reason: r, screen: 'sub' }, [...said, ...toStore], 'manage_subscription')
    }
    case 'store':
    case 'continue':
      return to({ screen: 'sub' }, toStore, 'manage_subscription')
    case 'accept':
      return to({ screen: null }, [], f.offer && f.reason ? 'offer' : null)
    case 'requestRefund':
      return to({ screen: 'sub' }, [['refund_requested', {}]], 'request_refund')
    case 'back':
      return to({ screen: f.screen === 'offer' ? 'reason' : f.screen === 'reason' ? 'sub' : f.screen === 'refund' ? f.from : null })
  }
}

// Only a renewing plan can be cancelled; lifetime purchases and ended plans can't.
export const canCancel = (sub: Subscription): boolean =>
  (sub.status === 'trial' || sub.status === 'active' || sub.status === 'grace' || sub.status === 'billing_retry') && sub.willRenew !== false && sub.period !== 'lifetime'

export const storeName = (sub: Subscription | null, android: boolean): string => (sub?.store === 'play' || (!sub?.store && android) ? 'Google Play' : 'App Store')

// The Subscription row: plan, then price and the next date that matters.
export function subscriptionSummary(sub: Subscription, t: Copy, date: (ms: number) => string): { plan: string; detail: string } {
  const when =
    sub.status === 'expired' || sub.status === 'refunded' ? t.ended
    : sub.status === 'trial' && sub.trialEndsAt ? fill(t.trialEnds, { date: date(sub.trialEndsAt) })
    : sub.status === 'cancelled' || sub.willRenew === false ? (sub.expiresAt ? fill(t.ends, { date: date(sub.expiresAt) }) : '')
    : sub.renewsAt ? fill(t.renews, { date: date(sub.renewsAt) })
    : ''
  return { plan: sub.product || t.subscription, detail: [sub.price, when].filter(Boolean).join(' · ') }
}

// "Did this help?" once a conversation is resolved and not rated yet; "Thanks" right after the user rated it.
export function csatPrompt(conv: Conversation | null | undefined, ratedHere: boolean): 'ask' | 'thanks' | null {
  if (ratedHere) return 'thanks'
  return conv?.status === 'resolved' && (conv.csat ?? null) === null ? 'ask' : null
}

export type RunState = 'pending' | 'done' | 'failed'
// A cancelled action (the user closed the store sheet) goes back to its idle look.
export const runState = (r: ActionResult): RunState | null => (r === 'cancelled' ? null : r)
