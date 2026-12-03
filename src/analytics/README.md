# Shotik analytics for React Native and Expo

See how people really use your app (what they tap, where they get stuck, which screens they come back to) and get facts with a proposed fix in Shotik → Insights. There's no native code: it works in any Expo dev client, and it adds about 16 KB of minified JS.

```tsx
import { ShotikAnalytics, ShotikAnalyticsRoot, ShotikMask, useShotikExpoRouter } from '@shotik/react-native/analytics'

ShotikAnalytics.init({ appKey: 'spk_…' })                          // the same key as Support; serverUrl defaults to DEFAULT_SERVER
ShotikAnalytics.trackRevenueCat(Purchases)                           // optional: purchases, renewals and trial conversions

export default function RootLayout() {
  useShotikExpoRouter()                                              // React Navigation: ShotikAnalytics.trackNavigation(ref)
  return <ShotikAnalyticsRoot>{/* your providers and <Stack /> */}</ShotikAnalyticsRoot>
}

ShotikAnalytics.track('walk_started', { minutes: 10 })              // your own events (no personal data)
ShotikAnalytics.identify(user.id)                                     // after sign-in; ShotikAnalytics.reset() on sign-out
```

## Onboarding and paywall funnel

Screens and in-screen steps are captured on their own, so a plain onboarding pager and a paywall already appear in the funnel. Add these calls for the moments the SDK cannot see:

```tsx
ShotikAnalytics.track('onboarding_step', { step: 'goal', index: 2 })       // your own step names; keep them identical across builds
ShotikAnalytics.track('onboarding_completed')
ShotikAnalytics.track('paywall_viewed', { placement: 'onboarding_end' })
ShotikAnalytics.sheet({ product: 'pro_yearly', outcome: 'shown' })          // outcome: 'shown' | 'confirmed' | 'cancelled' | 'failed' | 'pending' | 'not_shown'
ShotikAnalytics.sheet({ product: 'pro_yearly', outcome: 'confirmed', priceString: '$39.99', currency: 'USD' })
// without RevenueCat: ShotikAnalytics.purchase({ product, status: 'start' | 'done' | 'cancel' | 'fail' })
```

The app key is public and safe in the bundle, so read it from `EXPO_PUBLIC_SHOTIK_KEY` or app config rather than hard-coding it. Get it in the Shotik Mac app under Support → SDK. The CLI (`npx -y @shotik/cli setup`) needs that app running; on a machine without it, paste the key yourself.

**What it captures on its own:** sessions, app open and close, screens (route patterns, never params), time on screen and scroll depth, taps with the element and position (for heatmaps), rage taps, taps that do nothing and how fast each tap got a response, in-screen steps (a fingerprint of which buttons are on screen, so onboarding pagers and multi-step paywalls split into steps), how long people spend in each text field (never what they type), JS errors and crashes, failed and slow network requests (method, host and a templated path only), slow screens and JS stalls, purchases, renewals and trial conversions (RevenueCat, from its customerInfo listener), the release (app version, build, Expo update id and channel when expo-updates is installed) gestures (long press, swipe, pan, pinch) and where each scroll container settled (with the carousel page), and, for 20% of sessions, wireframes of each screen plus a wireframe replay. Every other session keeps the last 30 s of replay in memory and sends it only after a rage, dead, unresponsive or error tap, an error or a crash, so a calm session sends none. `replay: false` turns replay off; `replay: { wifiOnly: true }` sends it only on Wi-Fi (needs `@react-native-community/netinfo` or `expo-network`). Each session's last close carries what the SDK itself cost (p95 tap and walk ms, bytes sent).

**Privacy by default:**
- It never reads text input values. Field timing carries how long a field was focused, an edit count and whether it ended up filled.
- Tap labels are accessibility labels (or a name made from the testID) by default: `labels: 'visible'` also sends short visible control text, `labels: 'none'` sends none. Emails, phone numbers, long numbers, ids and tokens are redacted on the device, here and in error messages, custom props and request paths.
- Health never leaves in a label: a tap or rage label that mentions a symptom, diagnosis, medication, vital, reproductive or mental health, or a body part (English and Russian, e.g. "Heel pain", "Пульс") is sent as `[health]`. `healthTerms: ['plantar', 'orthot*']` adds your own words (a trailing `*` matches any ending). The filter can't be turned off; element ids are unaffected.
- Custom prop keys that look like personal data (`email`, `phone`, `name`, `token`, `password`, `address`) are dropped, with a warning in development.
- Replay is wireframes too: boxes, text bars and one box for inputs, masked views and web views; gestures and scrolls carry distances and offsets, never touch positions.
- Wireframes are on for 20% of sessions by default (`snapshots: 0.2`; `snapshots: 0` turns them off). They hold boxes only (kind and position), draw text as bars with no characters, and contain no images.
- `<ShotikMask>` (or `shotikMask` on any view) hides it from labels, wireframes, replay and tap positions; secure text inputs are always masked. Masking can't be turned off: there is no option that unmasks inputs, and replay never reads text from any view, masked or not.
- `serverUrl` is optional (default `DEFAULT_SERVER`, `https://ingest.shotik.app`). Release builds send nothing over plain `http://` except to loopback, `*.local` and private network addresses.
- `init({ consent: 'pending' })` keeps events on the device until `ShotikAnalytics.setConsent('granted')`. `optOut()` drops them.
- `ShotikAnalytics.forget()` answers a user's data deletion request: it drops what is still on the device, has the server delete everything recorded for the install (events, wireframes, replay) and starts over as a new install. It resolves `false` when the server can't be reached; call it again to retry.

**What replay collects** (for the App Store privacy label, all under Product Interaction, not linked to the user, used for analytics): screen layouts as boxes (kind, position, size, background color, corner radius), the screen's route pattern, scroll offsets, gesture kinds with distances, and the session and install ids it belongs to. Never text, input values, images, web content or touch positions. Keyframes and diffs are kept 30 days unless an insight cites the session.

**Footprint:** a single capture-phase touch listener, a 500 ms stall timer, and batched uploads (up to 300 events every 10 s and on background). Batches are dictionary-packed, and the queue persists offline. Nothing runs on the touch path except an O(depth) walk up the tree.

**For agents:** recipe.json in this folder is the machine-readable integration that Shotik's coding chats follow.
