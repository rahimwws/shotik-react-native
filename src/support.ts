// The app-facing singleton: configure once, identify after sign-in, open the widget from anywhere. Calls made before
// configure() (an auth listener at module scope, a push token on launch) are held and applied when it runs.

import { Linking, Platform } from 'react-native'
import { SupportClient, notificationConversation, serverUrlOf } from './client'
import type { SupportConfig, UserInfo } from './client'
import { nativeDevice, nativeStorage } from './native'

let current: SupportClient | null = null
const watchers = new Set<(c: SupportClient) => void>()
const held: { user: UserInfo | null; push: { token: string | null; platform: string } | null; open: { id: string | null | undefined } | null } = { user: null, push: null, open: null }

export const ShotikSupport = {
  configure(config: SupportConfig): SupportClient {
    if (current && current.config.appKey === config.appKey && current.config.serverUrl === serverUrlOf(config.serverUrl)) return current
    current?.stop()
    const c = new SupportClient({ storage: nativeStorage(), device: nativeDevice, openUrl: (url) => Linking.openURL(url).catch(() => {}), ...config })
    current = c
    if (held.push) c.setPushToken(held.push.token, held.push.platform).catch(() => {})
    if (held.user) c.identify(held.user).catch(() => {})
    if (held.open) c.open(held.open.id)
    held.user = held.push = held.open = null
    for (const fn of watchers) fn(c)
    return c
  },
  get client(): SupportClient | null {
    return current
  },
  onConfigure(fn: (c: SupportClient) => void): () => void {
    watchers.add(fn)
    return () => void watchers.delete(fn)
  },
  identify(user: UserInfo = {}): Promise<void> {
    if (current) return current.identify(user)
    held.user = { ...held.user, ...user }
    return Promise.resolve()
  },
  setPushToken(token: string | null, platform: string = Platform.OS): Promise<void> {
    if (current) return current.setPushToken(token, platform)
    held.push = { token, platform }
    return Promise.resolve()
  },
  open(conversationId?: string | null): void {
    if (current) current.open(conversationId)
    else held.open = { id: conversationId }
  },
  // A tap on a support push opens its conversation. Pass the expo-notifications response (or its content.data); false
  // when it isn't a support push.
  openFromNotification(notification: unknown): boolean {
    const id = notificationConversation(notification)
    if (id) ShotikSupport.open(id)
    return !!id
  },
  close(): void {
    current?.close()
  },
  reset(): Promise<void> {
    held.user = null
    return current ? current.reset() : Promise.resolve()
  }
}
