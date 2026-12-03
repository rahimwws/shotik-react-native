## 0.3.1

Support
- Push: replies the app didn't get over the live stream within about 3 s go out as a push (Expo tokens through Expo, native iOS tokens through APNs with the app's .p8 key set in Shotik). `ShotikSupport.openFromNotification(response)` opens the conversation; `notificationConversation` reads it from any notification shape.
- Purchase handlers: `revenueCatActions(Purchases)`, `storeKitActions({ restore, manage? })` and `combineActions(...)`, with no dependency on any purchase library. A handler can declare `kinds`; `onAction` gets the client as its second argument.
- identify sends `capabilities`, the action kinds this install can run (`client.capabilities()`, same rule as `client.canRun`). Action buttons under messages that can't run here are hidden, like the Subscription rows.
- Identity: replies are labelled "<name> · <App> Support" (or "<App> Support") with the avatar from Shotik; no AI label or AI mark. The `ai` copy key is gone.
- Disclosure: when Shotik says so (on, off, or EU/EEA users only), one quiet line opens the chat: "Replies may come from an AI assistant. Ask anytime for a person."

## 0.3.0

Transport (analytics and support)
- serverUrl is optional in ShotikAnalytics.init, ShotikSupportProvider and the support client config. Without it the SDK uses DEFAULT_SERVER (https://ingest.shotik.app), one exported constant.
- Release builds (__DEV__ false, debug off) send nothing to a plain http:// host other than loopback, *.local, 10/8, 172.16/12, 192.168/16, 169.254/16 and IPv6 fc00::/7, and log one warning; https and dev builds are unrestricted.
- 429 and 503 with Retry-After (seconds or an HTTP date) hold analytics events, snapshots, replay, support sends and identify for at least that long, capped at 1 h. Without the header the existing backoff applies.
- An events upload that gets 413 halves the batch for the next attempt (300, 150, … 1) instead of dropping it; a single event that still gets 413 is dropped, and the next batch after a success is 300 again. Snapshots and replay chunks that get 413 are dropped like other 4xx. A replay 403 (replay_off, replay_quota) drops the queued chunks and turns replay off until the next launch; events are unaffected.

Analytics
- Health filter: a tap or rage label containing a health term (built-in English and Russian lexicon: symptoms, diagnoses, medication, vitals, reproductive and mental health, body parts) is sent as [health]. healthTerms adds app terms. It runs after redaction, can't be turned off, and leaves element ids alone.

## 0.2.1

Analytics
- Replay captures and UI-state fingerprints are time-sliced: a walk runs at most one slice per frame, each under 1 ms, and the replay chunk gets its own slice when the walk's last one ran long. perf.walk and perf.fp on close are now per-slice p95.
- Replay captures are dirty-only: a subtree whose host props, position and scroll key did not change since the last capture reuses its nodes without being measured again.
- A capture or fingerprint walk is dropped and retried when a finger goes down or React commits between its slices (a gesture, an animation, a new tree), and runs through after 3 drops in a row. Captures stay at most one per second.

## 0.2.0

Analytics
- Release context on every session: app version, build and OTA update id (optional peer expo-updates), channel, runtime, SDK id ('rn/<version>'), UTC offset, and a dev flag in __DEV__.
- Taps carry the response time to the next screen change or request; rage taps fire only when a tap in the burst got no response. Fixes a bug where an ancestor such as GestureHandlerRootView or a ScrollView counted as the press handler, so taps were never dead.
- New events: gesture (long press, swipe, pan, pinch), settled scroll, field timing, UI-state fingerprints, net (failed or slow requests only), and close perf.
- Session replay: sampled streaming plus a 30 s on-device ring released by a rage, dead, unresponsive or error tap, an error or a crash, uploaded to /analytics/v1/replay. Optional peers @react-native-community/netinfo and expo-network enable the Wi-Fi-only check. Inputs and masked views never leave the device.
- Privacy: redact(), a labels option (default a11y), masked taps drop their coordinates, shotikMask on any view, and ShotikAnalytics.forget() wipes the device and starts a new anonymous install.
- Store-truth purchases from RevenueCat (renewals are not new purchases). The iOS inactive state no longer closes a visit; snapshot upload retries on 5xx and 429.
- sendTestEvent for checking an install from the app.

Support (v1.1 and v2 widget)
- AI consent line, subscription context, action buttons in messages, the friction chip, "Did this help?" and review moments.
- Subscription screen with honest cancel (one reason, at most one founder alternative, Cancel in the store on the same screen), a help-first refund screen and a Rate row.
- Delete my data: wipes the device and the analytics install, then asks the server to erase.
- A send that hits a network error, 5xx or 429 now waits quietly (shipped in 0.1.1); only a 4xx shows Not sent.
