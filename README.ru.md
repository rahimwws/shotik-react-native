# @shotik/react-native

SDK Shotik для React Native и Expo: чат поддержки внутри приложения и продуктовая аналитика в одном пакете. English:
[README.md](README.md).

Поддержка — это чат внутри вашего приложения. Пользователь пишет из приложения, разговор попадает во входящие Support в
Shotik на вашем Mac, а отвечаете вы или ИИ. Ответы приходят вживую, а для тех, кто закрыл приложение, записываются
события, готовые к пушу.

- Чистый TypeScript без нативного кода: работает в любом Expo dev client и в bare RN без пересборки.
- Peer-зависимости: `react`, `react-native`. Если в приложении уже есть `expo-device`, `expo-application`,
  `expo-localization` (контекст устройства) и `@react-native-async-storage/async-storage` или `expo-secure-store`
  (хранилище), SDK ими пользуется. Без них — `Platform`, `Intl` и память.
- Анонимный пользователь получает сохраняемый id. После входа его чаты переходят к вошедшему пользователю.
- Отправка оптимистичная и встаёт в очередь без сети. Поток переподключается с паузами и догоняет пропущенное, когда
  приложение возвращается на передний план.
- Нативный по ощущениям лист чата: ручка, пружинное открытие и закрытие, обход клавиатуры, по желанию плавающая кнопка
  со счётчиком непрочитанного, статусы (отправляется, отправлено, доставлено, прочитано), индикатор набора, быстрые
  ответы, «Позвать человека», фото и скриншоты, светлая и тёмная темы, Dynamic Type, VoiceOver и RTL. Тексты на
  английском или русском, по языку устройства.
- Небольшой: около 44 КБ минифицированного кода на весь SDK (14 КБ в gzip). До первого открытия рисуется только
  кнопка, а все анимации идут на нативном драйвере.

## 1. Установка

```sh
npx expo install @shotik/react-native      # или: npm install / bun add / pnpm add / yarn add @shotik/react-native
```

Раньше SDK лежал копией в `vendor/shotik-support-react-native`? Удалите эту зависимость и папку и замените импорты
`@shotik/support-react-native` на `@shotik/react-native`. Экспорты те же.

## 2. Оберните корень

Публичный ключ (`spk_…`) возьмите в Shotik → Support → SDK. Это публичный ключ приложения, его можно класть в бандл.

```tsx
// app/_layout.tsx (Expo Router) или App.tsx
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

Провайдер анонимно определяет пользователя, держит поток открытым, пока приложение на переднем плане, и рисует
`<SupportWidget/>` — нижний лист, который монтируется при первом открытии. С `widget={false}` вы ставите
`<SupportWidget/>` сами, пропсы те же.

**Сервер.** `serverUrl` можно не передавать: тогда SDK шлёт в ingest Shotik, `DEFAULT_SERVER`
(`https://ingest.shotik.app`, экспортируется из пакета). Свой сервер задаёт `serverUrl`, например Mac при разработке
(`http://127.0.0.1:4590` в симуляторе, `http://<mac>.local:4590` или LAN-адрес на устройстве). В релизных сборках
(`__DEV__` false, без `debug`) обычный `http://` разрешён только для loopback, `*.local` и частных сетей (10/8,
172.16/12, 192.168/16, 169.254/16, IPv6 fc00::/7); с любым другим `http://`-хостом SDK ничего не отправляет и один
раз пишет предупреждение, так что для публичного сервера нужен `https://`. На 429 или 503 с `Retry-After` SDK ждёт
указанное время (не больше часа) и только потом шлёт снова; очередь сообщений и событий при этом сохраняется.

### Фирменный вид

```tsx
<ShotikSupportProvider
  appKey="spk_…"
  serverUrl="https://support.example.com"
  launcher                                   // плавающая кнопка со счётчиком (по умолчанию выкл.)
  title="Walkito"                            // заголовок (по умолчанию "Support" / "Поддержка")
  teamName="Walkito Support"                 // подпись над ответами, пока не загрузилось имя из Shotik (по умолчанию "Team" / "Команда")
  quickReplies={['Оплата', 'Сообщить об ошибке']} // чипы в новом разговоре
  theme={{ accent: '#FF5A1F', radius: 18, font: 'Inter-Regular', fontBold: 'Inter-SemiBold' }}
  locale="ru"                                // по умолчанию язык устройства; запасной — en
>
```

| `theme` | По умолчанию | |
|---|---|---|
| `accent` | синий iOS | Ваши пузыри, кнопка отправки, плавающая кнопка, ссылки |
| `onAccent` | `#FFFFFF` | Текст и значки на акцентном цвете |
| `radius` | `18` | Скругление пузырей; лист, чипы и поле следуют за ним |
| `font`, `fontBold` | системный | `fontFamily` для обычного и полужирного текста |
| `scheme` | системная | Принудительно `'light'` или `'dark'` |
| `light`, `dark` | | Свои цвета: `bg raised line text sub faint danger ok warn backdrop` |

### Вложения (необязательно)

Кнопка вложения появляется, только если в приложении уже есть один из пакетов (обоим нужна нативная сборка, поэтому SDK
сам их не добавляет):

- `expo-image-picker`: фото из галереи.
- `react-native-view-shot`: скриншот приложения (лист на это время отходит в сторону).

Картинки загружаются на сервер Shotik (до 8 МБ) и видны во входящих Shotik.

### Иконки (необязательно)

С `react-native-svg` (в Expo-приложениях он обычно есть) виджет рисует иконки из бесплатного набора Pikaicons (MIT). Без него — простые
встроенные формы.

## 3. Откройте чат

```tsx
import { ShotikSupport } from '@shotik/react-native'

<Row label="Помощь" onPress={() => ShotikSupport.open()} />
```

Диплинк (и тап по пушу): в Expo Router добавьте `app/support.tsx`:

```tsx
export { SupportRoute as default } from '@shotik/react-native'
```

Тогда `myapp://support` открывает чат поверх текущего экрана.

## 4. Пользователь после входа

```ts
ShotikSupport.identify({ userId: user.id, email: user.email, name: user.name, attributes: { plan: 'pro' } })
// выход
ShotikSupport.reset()
```

Вызывать можно где угодно, даже на уровне модуля до монтирования провайдера: вызовы до `configure` ждут его.
Каждый identify отправляет контекст устройства: платформу, версию ОС, модель, версию и сборку приложения, язык и
часовой пояс.

## 5. Пуши

Получите токен через expo-notifications и передайте его. Подойдёт любой из двух:

```ts
import * as Notifications from 'expo-notifications'

const { status } = await Notifications.requestPermissionsAsync()
if (status === 'granted') {
  // токен Expo (уходит через пуш-сервис Expo, ключи не нужны)
  const { data } = await Notifications.getExpoPushTokenAsync({ projectId })
  ShotikSupport.setPushToken(data, Platform.OS)
  // или нативный токен APNs (iOS; уходит прямо в APNs с вашим ключом .p8, заданным в Shotik)
  // const { data } = await Notifications.getDevicePushTokenAsync()
  // ShotikSupport.setPushToken(data, 'ios')
}

// Нажатие на пуш поддержки открывает его разговор.
Notifications.addNotificationResponseReceivedListener((response) => ShotikSupport.openFromNotification(response))
const last = await Notifications.getLastNotificationResponseAsync()
if (last) ShotikSupport.openFromNotification(last)
```

Ответ, который приложение не получило по живому потоку примерно за 3 секунды, уходит пушем: заголовок — та же строка
имени, что в виджете («Mia · Walkito Support»), текст — первые 140 символов ответа, данные — `{ conversationId, messageId }`
(на iOS разговор ещё и группирует уведомления). Токенам Expo больше ничего не нужно. Нативным токенам APNs нужен ключ
APNs приложения в Shotik (team id, key id, bundle id, файл .p8, sandbox или production). Чистые токены FCM (Android без
Expo) пока не отправляются. Токен, который Apple или Expo считают недействительным, удаляется.
`openFromNotification(x)` принимает ответ на уведомление, его `content.data` или данные пуша и возвращает false для
всего, что не пуш поддержки.

## Хук и API

```ts
const { conversations, messages, unread, unreadBy, typing, status, open, send, retry, handoff, select, close } = useSupport()
```

| | |
|---|---|
| `ShotikSupport.configure({ appKey, serverUrl })` | Делает провайдер, когда получает пропсы. Вызовите сами, чтобы пользоваться хуком без пропсов провайдера. |
| `identify(user?)`, `reset()` | Вошедший пользователь / выход (новый анонимный id). |
| `setPushToken(token, platform?)` | Токен Expo или APNs/FCM; `null` очищает. |
| `open(conversationId?)`, `close()` | Показать или скрыть лист. |
| `status` | `idle · identifying · connecting · live · offline · error` |
| `send(body, conversationId?, attachments?)` | Оптимистично. Без id начинает новый разговор. `attachments`: `[{ uri, type?, width?, height? }]` (file:// или data:). Возвращает локальное сообщение. |
| `retry(localId)` | Повторить сообщение с `pending: 'failed'`. |
| `handoff(conversationId)` | «Позвать человека»: разговор уходит в список Needs human, ИИ перестаёт отвечать. |
| `typing` | `{ [conversationId]: 'ai' \| 'founder' }`, пока ИИ пишет черновик или вы печатаете в Shotik. |
| `receiptOf(message, list, conversation, offline?)` | `sending · queued · failed · sent · delivered · seen` для ваших сообщений. Доставлено = дошло до Shotik; прочитано = вы открыли его там. |
| `SupportClient` (`@shotik/react-native/client`) | Ядро без привязки к платформе, работает и вне React. |

### Согласие, кнопки, подписка и оценка (протокол v1.1)

```tsx
ShotikSupport.configure({
  appKey: 'spk_…',
  serverUrl: 'https://support.example.com',
  appStoreId: '1234567890',                         // ссылки на отзыв и в магазин
  onAction: revenueCatActions(Purchases),          // кнопки под сообщениями и экран «Подписка»
})
ShotikSupport.client?.setSubscription({ status: 'active', product: 'Pro yearly', price: '$39.99', renewsAt, willRenew: true, store: 'app_store' })
```

- **Согласие на ИИ.** Пока пользователь не выбрал, над полем ввода стоит строка «Ответы может готовить ИИ, команда их
  проверяет.» с кнопками «Разрешить» и «Только человек» (`setAiConsent`). Если приложение уже спросило, передайте
  `aiConsent` в `configure`.
- **Кнопки в сообщениях.** Ответ может нести до 3 кнопок. Нажатие вызывает `onAction` для этого вида, а без него открывает
  страницу магазина. Пока действие идёт, на кнопке видно, что идёт работа, потом появляется галочка или знак ошибки.
  Кнопка, которую нельзя выполнить в этой установке, не показывается, а identify сообщает Shotik, какие виды здесь
  работают (`capabilities`), так что ответы предлагают только их.
- **Обработчики покупок.** Библиотека покупок не зависимость, передайте свою:

  ```ts
  import { combineActions, revenueCatActions, storeKitActions } from '@shotik/react-native'

  onAction: revenueCatActions(Purchases)              // восстановление (и setSubscription), «Управлять подпиской»
  onAction: storeKitActions({ restore: async () => (await getAvailablePurchases()).length > 0 })  // react-native-iap, expo-iap, StoreKit
  onAction: combineActions(revenueCatActions(Purchases), Object.assign(myCustom, { kinds: ['custom'] }))
  ```

  Каждый возвращает `'done'`, `'failed'` или `'cancelled'`. `false` из `restore` значит, что восстанавливать нечего
  (`'failed'`). Без обработчика восстановления кнопки «Восстановить» нет нигде. Обработчик без `kinds` берёт все виды;
  если он ничего не вернул, откроется страница магазина.
- **Подписка.** После `setSubscription` на главной виджета появляется строка «Подписка». В ней «Управлять подпиской»,
  «Восстановить покупки» и «Ввести код» (каждая, только когда её можно выполнить), «Запросить возврат» и «Отменить
  подписку». Отмена задаёт один необязательный вопрос о причине, и «Отменить в App Store» остаётся на том же экране. Если
  для этой причины в Shotik задан другой вариант, он показывается один раз рядом с «Продолжить отмену» в том же размере.
  Выбор открывает чат с вами, а код приходит в вашем ответе. «Подписка оформлена по ошибке» сразу ведёт на экран
  возврата: там сначала «Восстановить покупки» и «Написать нам», а «Запросить возврат» видно без прокрутки.
- **Оценить {app}.** Строка на главной открывает страницу отзыва в магазине. Для подписи передайте провайдеру `appName`.
- **Подсказка при проблеме.** После `friction(…)` (неудачная покупка, гневные нажатия, повторная ошибка) виджет
  показывает «Что-то не так? Напишите нам». Чтобы разместить её самостоятельно, используйте
  `<SupportFrictionChip style={…}/>` и `frictionChip={false}` у провайдера.
- **Оценка.** Решённый разговор один раз спрашивает «Это помогло?»: «Да» или «Нет», после «Нет» можно оставить строку.
- **Удалить мои данные** (Apple 5.1.1(v), GDPR). Последняя строка на главной, видна всегда. После подтверждения вызывает
  `deleteMyData()`: устройство сразу всё забывает (переписки, очередь, id, аналитику), а сервер стирает остальное. Без
  сети виджет говорит, что удаление завершится, когда появится связь, и повторяет запрос сам. Из своих настроек
  вызывайте `ShotikSupport.client?.deleteMyData()`.

Ответы подписаны именем из Shotik («Mia · Walkito Support» или «Walkito Support» без имени, с аватаром), а пока оно не
загрузилось — `teamName`. Где нужно уведомление об ИИ (всегда, никогда или только для пользователей из ЕС/ЕЭЗ, это
настраивается в Shotik), чат открывается одной тихой строкой: «Ответы может давать ИИ-ассистент. В любой момент можно
позвать человека.»

## Аналитика

В том же пакете есть аналитика: `@shotik/react-native/analytics`, с тем же ключом.

```tsx
import { ShotikAnalytics, ShotikAnalyticsRoot, useShotikExpoRouter } from '@shotik/react-native/analytics'

ShotikAnalytics.init({ appKey: 'spk_…' })   // serverUrl по умолчанию — DEFAULT_SERVER

export default function RootLayout() {
  useShotikExpoRouter()
  return <ShotikAnalyticsRoot>{/* ваши провайдеры и <Stack /> */}</ShotikAnalyticsRoot>
}
```

Сама собирает сессии, экраны (шаблоны маршрутов, без параметров), тапы, rage-тапы, ошибки, медленные экраны, покупки
RevenueCat и для 20% сессий вайрфреймы экранов (`snapshots: 0.2`; `snapshots: 0` выключает). Вайрфреймы — только
прямоугольники без символов текста и без картинок. Значения полей ввода не читаются никогда, `<ShotikMask>` скрывает
вид целиком, а `init({ consent: 'pending' })` держит события на устройстве до согласия. Подробности —
[src/analytics/README.md](src/analytics/README.md).

## Если что-то не так

- **Статус остаётся `offline`.** Телефон не достаёт до `serverUrl`. Симулятор видит Mac по `http://127.0.0.1:<порт>`,
  а устройству нужен адрес Mac в локальной сети (`http://192.168.x.x:<порт>`) или HTTPS. Проверьте
  `curl <serverUrl>/health`.
- **Статус `error` и «unknown app key».** Ключ не от этого сервера. Создайте его заново в Shotik.
- **Обычный `http://` блокируется на устройстве.** App Transport Security в релизе пускает только HTTPS. Используйте
  HTTPS или исключение ATS только для разработки.
- **Ничего не сохраняется между запусками.** Поставьте `expo-secure-store` или
  `@react-native-async-storage/async-storage`. Без них анонимный id сбрасывается при каждом запуске.
- **TypeScript не находит типы.** Они лежат в `dist/` и подключаются через `exports`. Нужен
  `moduleResolution: "bundler"` (по умолчанию в Expo). Metro читает исходники TypeScript из `src/`.
- **`myapp://support` показывает «not found».** Нет файла маршрута или корень роутера — `src/app`. Положите
  `support.tsx` рядом с корневым `_layout.tsx`.
- **Сообщения висят в «Отправляется».** Без сети, а также пока сервер недоступен или отвечает 5xx/429, под ними
  «Отправим, когда появится связь» (часы), а шапка показывает их число; уйдут сами, когда сервер станет доступен.
  «Не отправлено · Повторить» появляется только при ответе 4xx.
- **Нет кнопки вложения.** В dev client нет ни `expo-image-picker`, ни `react-native-view-shot`. Поставьте один и
  пересоберите dev client.
