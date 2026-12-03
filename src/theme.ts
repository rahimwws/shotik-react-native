// Brand theme and copy for the widget. Colors follow the system scheme; the founder's brand sets accent, radius and
// font. Copy is a small en/ru catalog picked from the device locale (or the locale prop), falling back to en.

export interface Colors {
  bg: string
  raised: string
  line: string
  text: string
  sub: string
  faint: string
  danger: string
  ok: string
  warn: string
  backdrop: string
}

export interface SupportTheme {
  // Brand color for your bubbles, the send button, the launcher and links.
  accent?: string
  // Text and icons drawn on the accent (default white).
  onAccent?: string
  // Bubble corner radius (default 18); the sheet, chips and fields follow it.
  radius?: number
  // fontFamily for regular and semibold text (default: the system font).
  font?: string
  fontBold?: string
  // Force a scheme instead of following the system.
  scheme?: 'light' | 'dark'
  light?: Partial<Colors>
  dark?: Partial<Colors>
}

const base: Record<'light' | 'dark', Colors> = {
  light: { bg: '#FFFFFF', raised: '#F2F2F4', line: 'rgba(0,0,0,0.08)', text: '#0B0B0C', sub: '#6B6B73', faint: '#A3A3AB', danger: '#E5484D', ok: '#30A46C', warn: '#E38A1B', backdrop: 'rgba(0,0,0,0.32)' },
  dark: { bg: '#161617', raised: '#252527', line: 'rgba(255,255,255,0.09)', text: '#F4F4F5', sub: '#9B9BA3', faint: '#6B6B73', danger: '#FF6369', ok: '#3DD68C', warn: '#FFB224', backdrop: 'rgba(0,0,0,0.5)' }
}

export interface Resolved extends Colors {
  dark: boolean
  accent: string
  onAccent: string
  radius: number
  font?: string
  fontBold?: string
}

export function resolveTheme(t: SupportTheme | undefined, system: 'light' | 'dark'): Resolved {
  const scheme = t?.scheme ?? system
  const dark = scheme === 'dark'
  return { ...base[scheme], ...t?.[scheme], dark, accent: t?.accent ?? (dark ? '#0A84FF' : '#007AFF'), onAccent: t?.onAccent ?? '#FFFFFF', radius: t?.radius ?? 18, font: t?.font, fontBold: t?.fontBold }
}

const en = {
  title: 'Support',
  greeting: 'How can we help?',
  online: 'Online',
  connecting: 'Connecting',
  offline: 'Offline',
  queuedN: '{n} queued',
  error: "Couldn't connect",
  retry: 'Retry',
  newMessage: 'New message',
  placeholder: 'Message',
  send: 'Send',
  close: 'Close',
  back: 'Back',
  attach: 'Attach',
  photo: 'Photo',
  screenshot: 'Screenshot',
  cancel: 'Cancel',
  remove: 'Remove',
  sending: 'Sending',
  queued: "Will send when you're back online",
  sent: 'Sent',
  delivered: 'Delivered',
  seen: 'Seen',
  failed: 'Not sent · Retry',
  team: 'Team',
  you: 'You',
  talk: 'Talk to a person',
  handedOff: 'A person will reply',
  resolved: 'Resolved',
  person: 'Person',
  typing: '{who} is typing',
  open: 'Open support',
  unreadN: '{n} unread',
  consent: 'Replies may be drafted by AI and checked by the team.',
  disclosure: 'Replies may come from an AI assistant. Ask anytime for a person.',
  consentAllow: 'Allow',
  consentPerson: 'Only a person',
  actionPending: 'In progress',
  actionDone: 'Done',
  actionFailed: "Didn't work",
  friction: 'Something wrong? Write to us',
  frictionClose: 'Not now',
  csatAsk: 'Did this help?',
  csatYes: 'Yes',
  csatNo: 'No',
  csatComment: 'What went wrong? (optional)',
  csatThanks: 'Thanks for the feedback',
  subscription: 'Subscription',
  renews: 'Renews {date}',
  ends: 'Ends {date}',
  trialEnds: 'Trial ends {date}',
  ended: 'Ended',
  manage: 'Manage subscription',
  restore: 'Restore purchases',
  redeem: 'Redeem code',
  refund: 'Request a refund',
  cancelSub: 'Cancel subscription',
  reasonTitle: 'Why are you cancelling?',
  reason_too_expensive: 'Too expensive',
  reason_not_using: 'Not using it enough',
  reason_bug: "Something doesn't work",
  reason_mistake: 'Subscribed by mistake',
  reason_other: 'Something else',
  skip: 'Skip',
  cancelIn: 'Cancel in {store}',
  offerTitle: 'Another option',
  continueCancel: 'Continue to cancel',
  offerDraft: "I'd like this offer: {label}",
  refundHelp: 'A restore or a quick chat often fixes it.',
  chatWithUs: 'Chat with us',
  rateApp: 'Rate {app}',
  rateThisApp: 'Rate the app',
  deleteData: 'Delete my data',
  deleteConfirm: "Delete your chats and app usage data? This can't be undone.",
  deleteBtn: 'Delete',
  deleted: 'Your data is deleted.',
  deletePending: "We'll finish deleting when you're back online."
}

export type Copy = typeof en

const ru: Copy = {
  title: 'Поддержка',
  greeting: 'Чем помочь?',
  online: 'В сети',
  connecting: 'Подключаемся',
  offline: 'Нет сети',
  queuedN: 'В очереди: {n}',
  error: 'Не удалось подключиться',
  retry: 'Повторить',
  newMessage: 'Новое сообщение',
  placeholder: 'Сообщение',
  send: 'Отправить',
  close: 'Закрыть',
  back: 'Назад',
  attach: 'Прикрепить',
  photo: 'Фото',
  screenshot: 'Снимок экрана',
  cancel: 'Отмена',
  remove: 'Убрать',
  sending: 'Отправляется',
  queued: 'Отправим, когда появится связь',
  sent: 'Отправлено',
  delivered: 'Доставлено',
  seen: 'Прочитано',
  failed: 'Не отправлено · Повторить',
  team: 'Команда',
  you: 'Вы',
  talk: 'Позвать человека',
  handedOff: 'Ответит человек',
  resolved: 'Решено',
  person: 'Человек',
  typing: '{who} печатает',
  open: 'Открыть поддержку',
  unreadN: 'Непрочитанных: {n}',
  consent: 'Ответы может готовить ИИ, команда их проверяет.',
  disclosure: 'Ответы может давать ИИ-ассистент. В любой момент можно позвать человека.',
  consentAllow: 'Разрешить',
  consentPerson: 'Только человек',
  actionPending: 'Выполняется',
  actionDone: 'Готово',
  actionFailed: 'Не получилось',
  friction: 'Что-то не так? Напишите нам',
  frictionClose: 'Не сейчас',
  csatAsk: 'Это помогло?',
  csatYes: 'Да',
  csatNo: 'Нет',
  csatComment: 'Что пошло не так? (необязательно)',
  csatThanks: 'Спасибо за отзыв',
  subscription: 'Подписка',
  renews: 'Продлится {date}',
  ends: 'Закончится {date}',
  trialEnds: 'Пробный период до {date}',
  ended: 'Закончилась',
  manage: 'Управлять подпиской',
  restore: 'Восстановить покупки',
  redeem: 'Ввести код',
  refund: 'Запросить возврат',
  cancelSub: 'Отменить подписку',
  reasonTitle: 'Почему отменяете?',
  reason_too_expensive: 'Слишком дорого',
  reason_not_using: 'Редко пользуюсь',
  reason_bug: 'Что-то не работает',
  reason_mistake: 'Подписка оформлена по ошибке',
  reason_other: 'Другое',
  skip: 'Пропустить',
  cancelIn: 'Отменить в {store}',
  offerTitle: 'Есть другой вариант',
  continueCancel: 'Продолжить отмену',
  offerDraft: 'Хочу это предложение: {label}',
  refundHelp: 'Часто помогает восстановление покупок или чат с нами.',
  chatWithUs: 'Написать нам',
  rateApp: 'Оценить {app}',
  rateThisApp: 'Оценить приложение',
  deleteData: 'Удалить мои данные',
  deleteConfirm: 'Удалить ваши переписки и данные об использовании приложения? Это нельзя отменить.',
  deleteBtn: 'Удалить',
  deleted: 'Ваши данные удалены.',
  deletePending: 'Удалим, когда появится сеть.'
}

export const catalogs: Record<string, Copy> = { en, ru }

export function copyFor(locale?: string): Copy {
  let tag = locale
  if (!tag) {
    try {
      tag = Intl.DateTimeFormat().resolvedOptions().locale
    } catch {}
  }
  return catalogs[(tag ?? 'en').slice(0, 2).toLowerCase()] ?? en
}

export const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''))
