# @shotik/react-native

Shotik SDK for React Native and Expo: in-app support chat and product analytics in one package. Русская версия:
[README.ru.md](README.ru.md).

Support is in-app chat for your app. Users write from your app; the conversation lands in Shotik's
Support inbox on your Mac, where you (or the AI) answer. Replies arrive live, and push-ready events are recorded for
users who closed the app.

- Pure TypeScript with no native code, so it runs in any Expo dev client or bare RN app without a rebuild.
- Peer dependencies: `react`, `react-native`. It uses these when your app already has them: `expo-device`,
  `expo-application`, `expo-localization` (device context), and `@react-native-async-storage/async-storage` or
  `expo-secure-store` (persistence). Without them it falls back to `Platform`, `Intl` and in-memory storage.
- Anonymous users get a persisted id. When they sign in, their chats move to the signed-in user.
- Sends are optimistic and queued while offline. The stream reconnects with backoff and catches up when the app
  returns to the foreground.
- A native-feeling chat sheet: drag handle, spring open and close, keyboard-avoiding, an optional floating launcher
  with an unread badge, receipts (sending, sent, delivered, seen), a typing indicator while the AI drafts or you type
  in Shotik, quick-reply chips, "Talk to a person", photos and screenshots, light and dark, Dynamic Type, VoiceOver
  and RTL. Copy is English or Russian, picked from the device locale.
- Small: about 44 KB minified for the whole SDK (14 KB gzipped). Nothing renders until the first open except the
  launcher, and every animation runs on the native driver.

## 1. Install

```sh
npx expo install @shotik/react-native      # or: npm install / bun add / pnpm add / yarn add @shotik/react-native
```

Moving from the vendored copy (`vendor/shotik-support-react-native`)? Remove that dependency and folder, then change
imports from `@shotik/support-react-native` to `@shotik/react-native`. The exports are the same.

## 2. Wrap your root

Get the public key (`spk_…`) from Shotik → Support → SDK. It is a public app key, so it is safe in the bundle.

```tsx
// app/_layout.tsx (Expo Router) or App.tsx
import { ShotikSupportProvider } from '@shotik/react-native'

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ShotikSupportProvider appKey="spk_…">
        <Stack />
      </ShotikSupportProvider>
    </GestureHandlerRootView>
  )
}
```

The provider identifies the user anonymously, keeps the live stream open while the app is in the foreground, and
renders `<SupportWidget/>`, a bottom sheet that mounts on the first open. Pass `widget={false}` to place
`<SupportWidget/>` yourself; it takes the same props.

**Server.** `serverUrl` is optional: without it the SDK talks to Shotik's ingest, `DEFAULT_SERVER`
(`https://ingest.shotik.app`, exported from the package). Pass `serverUrl` to use your own server, for example the Mac
during development (`http://127.0.0.1:4590` on the simulator, `http://<mac>.local:4590` or its LAN address on a
device). Release builds (`__DEV__` false, no `debug`) only use plain `http://` for loopback, `*.local` and private
network addresses (10/8, 172.16/12, 192.168/16, 169.254/16, IPv6 fc00::/7); any other `http://` host sends nothing
and logs one warning, so use `https://` for a public server. When the server answers 429 or 503 with `Retry-After`, the
SDK waits that long (at most an hour) before sending again; queued messages and events are kept meanwhile.

### Brand it

```tsx
<ShotikSupportProvider
  appKey="spk_…"
  serverUrl="https://support.example.com"
  launcher                                   // floating button with the unread badge (default off)
  title="Walkito"                            // header (default "Support" / "Поддержка")
  teamName="Walkito Support"                 // label above replies until Shotik's identity loads (default "Team" / "Команда")
  quickReplies={['Billing', 'Report a bug']} // chips on a new conversation
  theme={{ accent: '#FF5A1F', radius: 18, font: 'Inter-Regular', fontBold: 'Inter-SemiBold' }}
  locale="ru"                                // default: the device locale; en is the fallback
>
```

| `theme` | Default | |
|---|---|---|
| `accent` | iOS blue | Your bubbles, send button, launcher, links |
| `onAccent` | `#FFFFFF` | Text and glyphs on the accent |
| `radius` | `18` | Bubble radius; the sheet, chips and field follow it |
| `font`, `fontBold` | system | `fontFamily` for regular and semibold text |
| `scheme` | system | Force `'light'` or `'dark'` |
| `light`, `dark` | | Override colors: `bg raised line text sub faint danger ok warn backdrop` |

Light and dark follow the system. Text scales with Dynamic Type, every control has a VoiceOver label, new replies are
announced, and layouts use start/end so RTL works.

### Attachments (optional)

The attach button appears only when the app already has one of these installed (both need a native build, so the SDK
never adds them for you):

- `expo-image-picker`: a photo from the library.
- `react-native-view-shot`: a screenshot of the app (the sheet steps aside while it is taken).

Images upload to the Shotik server (8 MB cap) and show in your Shotik inbox.

### Icons (optional)

With `react-native-svg` installed (Expo apps usually have it), the widget draws its icons from the Pikaicons free pack (MIT).
Without it, simple built-in shapes stand in.

## 3. Open it

```tsx
import { ShotikSupport } from '@shotik/react-native'

<Row label="Help" onPress={() => ShotikSupport.open()} />
```

Deep link (and push taps): with Expo Router, add `app/support.tsx`:

```tsx
export { SupportRoute as default } from '@shotik/react-native'
```

`myapp://support` then opens the chat over the current screen.

## 4. Identify after sign-in

```ts
ShotikSupport.identify({ userId: user.id, email: user.email, name: user.name, attributes: { plan: 'pro' } })
// sign-out
ShotikSupport.reset()
```

You can call it anywhere, including at module scope before the provider mounts, because calls made before
`configure` are held until it runs. Every identify sends the device context: platform, OS version, model, app
version and build, locale and time zone.

## 5. Push

Get a token with expo-notifications and hand it over. Either kind works:

```ts
import * as Notifications from 'expo-notifications'

const { status } = await Notifications.requestPermissionsAsync()
if (status === 'granted') {
  // Expo push token (sent through Expo's push service, no credentials needed)
  const { data } = await Notifications.getExpoPushTokenAsync({ projectId })
  ShotikSupport.setPushToken(data, Platform.OS)
  // or the native APNs token (iOS; sent straight to APNs with your .p8 key, set in Shotik)
  // const { data } = await Notifications.getDevicePushTokenAsync()
  // ShotikSupport.setPushToken(data, 'ios')
}

// A tap on a support push opens its conversation.
Notifications.addNotificationResponseReceivedListener((response) => ShotikSupport.openFromNotification(response))
const last = await Notifications.getLastNotificationResponseAsync()
if (last) ShotikSupport.openFromNotification(last)
```

A reply the app didn't get over the live stream within about 3 seconds goes out as a push: the title is the name line
the widget shows ("Mia · Walkito Support"), the body is the reply's first 140 characters, and the data is
`{ conversationId, messageId }` (on iOS the conversation is also the notification's thread). Expo tokens need nothing
else. Native APNs tokens need the app's APNs key in Shotik (team id, key id, bundle id, the .p8 file, sandbox or
production). Raw FCM tokens (Android without Expo) aren't sent yet. A token Apple or Expo reports as gone is dropped.
`openFromNotification(x)` takes the notification response, its `content.data` or the push data, and returns false for
anything that isn't a support push.

## Hook and API

```ts
const { conversations, messages, unread, unreadBy, typing, status, open, send, retry, handoff, select, close } = useSupport()
```

| | |
|---|---|
| `ShotikSupport.configure({ appKey, serverUrl })` | Done by the provider when it gets props. Call it yourself to use the hook without the provider's props. |
| `identify(user?)`, `reset()` | Signed-in user / sign-out (new anonymous id). |
| `setPushToken(token, platform?)` | Expo or APNs/FCM token; `null` clears it. |
| `open(conversationId?)`, `close()` | Show or hide the sheet. |
| `status` | `idle · identifying · connecting · live · offline · error` |
| `send(body, conversationId?, attachments?)` | Optimistic. Without an id it starts a new conversation. `attachments`: `[{ uri, type?, width?, height? }]` (file:// or data:). Returns the local message. |
| `retry(localId)` | Resend a message marked `pending: 'failed'`. |
| `handoff(conversationId)` | "Talk to a person": the conversation goes to your Needs-human list and the AI stops answering it. |
| `typing` | `{ [conversationId]: 'ai' \| 'founder' }` while the AI drafts or you type in Shotik. |
| `receiptOf(message, list, conversation, offline?)` | `sending · queued · failed · sent · delivered · seen` for your messages. Delivered = reached Shotik; seen = you read it there. |
| `SupportClient` (`@shotik/react-native/client`) | The platform-free core, usable outside React. |

### Consent, actions, subscription and rating (protocol v1.1)

```tsx
ShotikSupport.configure({
  appKey: 'spk_…',
  serverUrl: 'https://support.example.com',
  appStoreId: '1234567890',                         // write-review and store links
  onAction: revenueCatActions(Purchases),          // buttons under messages and the Subscription screen
})
ShotikSupport.client?.setSubscription({ status: 'active', product: 'Pro yearly', price: '$39.99', renewsAt, willRenew: true, store: 'app_store' })
```

- **AI consent.** Until the user picks, one line above the composer says "Replies may be drafted by AI and checked by the
  team." with Allow / Only a person (`setAiConsent`). Pass `aiConsent` to `configure` if your app already asked.
- **Action buttons.** Replies can carry up to 3 buttons. A tap runs `onAction` for that kind, or the store page when
  there is no handler. While it runs the button shows progress, then a tick or a failed mark. A button that can't run
  on this install isn't shown, and identify tells Shotik which kinds can run here (`capabilities`), so replies only
  offer those.
- **Purchase handlers.** No purchase library is a dependency; pass yours in:

  ```ts
  import { combineActions, revenueCatActions, storeKitActions } from '@shotik/react-native'

  onAction: revenueCatActions(Purchases)              // restore (and setSubscription), Manage subscription
  onAction: storeKitActions({ restore: async () => (await getAvailablePurchases()).length > 0 })  // react-native-iap, expo-iap, StoreKit
  onAction: combineActions(revenueCatActions(Purchases), Object.assign(myCustom, { kinds: ['custom'] }))
  ```

  Each returns `'done'`, `'failed'` or `'cancelled'`. `restore` returning `false` means nothing was restored
  (`'failed'`). Without a restore handler there is no Restore button anywhere. A handler without `kinds` claims every
  kind; return nothing from it to fall back to the store pages.
- **Subscription.** With `setSubscription`, the widget home shows a Subscription row. It opens Manage subscription,
  Restore purchases and Redeem code (each only when it can run), Request a refund and Cancel subscription. Cancel asks one
  optional reason and keeps "Cancel in App Store" on the same screen. If you set an alternative for that reason in
  Shotik, it shows once, next to "Continue to cancel" at the same size. Taking it opens a chat to you, and your reply
  sends the code. "Subscribed by mistake" goes straight to the refund screen, which offers Restore and Chat first and
  keeps Request a refund in view.
- **Rate {app}.** A home row opens the store's write-review page. Pass `appName` to the provider for the label.
- **Friction chip.** After `friction(…)` (a failed purchase, rage taps, a repeated error) the widget shows "Something
  wrong? Write to us". Place it yourself with `<SupportFrictionChip style={…}/>` and `frictionChip={false}` on the
  provider.
- **Rating.** A resolved conversation asks "Did this help?" once (Yes / No, then an optional line after No).
- **Delete my data** (Apple 5.1.1(v), GDPR). The last home row, always there. After a confirm it calls `deleteMyData()`:
  the device forgets at once (chats, queue, ids, analytics), and the server erases the rest. Offline it says it will
  finish once the device is back online and retries on its own. Call `ShotikSupport.client?.deleteMyData()` from your
  own settings too.

Conversation status `needs_human` shows a "A person will reply" strip above the composer. Replies are labelled with the
identity set in Shotik ("Mia · Walkito Support", or "Walkito Support" without a first name, with its avatar), or
`teamName` until it loads. Where the AI notice applies (always, never, or EU/EEA users only, set in Shotik), one quiet line
opens the chat: "Replies may come from an AI assistant. Ask anytime for a person." After an AI answer the thread offers its quick replies (from the answer, or the defaults you set in
Shotik as `support.quickReplies:<appId>`) and "Talk to a person".

## Analytics

The same package ships analytics at `@shotik/react-native/analytics`, using the same key and no extra install:

```tsx
import { ShotikAnalytics, ShotikAnalyticsRoot } from '@shotik/react-native/analytics'

ShotikAnalytics.init({ appKey: process.env.EXPO_PUBLIC_SHOTIK_KEY ?? '' })   // serverUrl is optional
ShotikAnalytics.track('paywall_viewed', { placement: 'onboarding_end' })
ShotikAnalytics.sheet({ product: 'pro_yearly', outcome: 'confirmed' })       // paywall outcomes
```

Wrap your root layout in `<ShotikAnalyticsRoot>`. Onboarding and paywall steps, event names and privacy defaults are in
[the analytics guide](https://shotik.app/docs) (also shipped in this package at `src/analytics/README.md`).

## Troubleshooting

- **Status stays `offline`.** The phone can't reach `serverUrl`. A simulator reaches the Mac at `http://127.0.0.1:<port>`,
  but a device needs the Mac's LAN address (`http://192.168.x.x:<port>`) or an HTTPS deployment. Check with
  `curl <serverUrl>/health`.
- **Status is `error` with "unknown app key".** The key doesn't belong to this server. Create it again in Shotik.
- **Plain `http://` is blocked on a device.** iOS App Transport Security allows only HTTPS in release builds. Use HTTPS,
  or add an ATS exception for development only.
- **Nothing persists between launches.** Install `expo-secure-store` or `@react-native-async-storage/async-storage`
  (both are optional). Without one, the anonymous id resets on every launch.
- **TypeScript can't find the types.** They ship in `dist/` and resolve through `exports`. Use
  `moduleResolution: "bundler"` (the Expo default). Metro reads the TypeScript source in `src/`.
- **`myapp://support` shows "not found".** The route file is missing, or your router root is `src/app`. Put
  `support.tsx` next to your root `_layout.tsx`.
- **Messages sit at "Sending".** While offline, or while the server is unreachable or answers 5xx/429, they show
  "Will send when you're back online" (clock) and the header counts them; they go out on their own once the server is
  reachable. Only a 4xx answer shows "Not sent · Retry".
- **No attach button.** Neither `expo-image-picker` nor `react-native-view-shot` is in the dev client. Install one
  and rebuild the dev client.

## Tests

The client is tested against a real Shotik server and a founder's synced store: identify, the user message arriving as
synced rows, the founder reply arriving on the stream, push-ready events, the offline queue across a restart,
reconnect, the anonymous-to-identified merge, a bad key, receipts (delivered, seen), typing (founder, throttled, and
AI drafting), attachments through the offline queue, and a Russian-speaking user (AI answer, handoff note).

```sh
node --disable-warning=ExperimentalWarning --test server/test/support.test.ts
```
