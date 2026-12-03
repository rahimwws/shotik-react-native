// @shotik/react-native: in-app support chat for React Native and Expo, backed by a Shotik workspace.

export { ShotikSupport } from './support'
export { ShotikSupportProvider, SupportFrictionChip, SupportRoute, SupportSheet, SupportWidget, useSupport } from './react'
export type { FrictionChipProps, ProviderProps, SheetViewProps, SupportApi, WidgetProps } from './react'
export { SupportClient, HttpError, memoryStorage, receiptOf, attachmentsOf, actionsOf, notificationConversation, ACTION_KINDS } from './client'
export { combineActions, revenueCatActions, revenueCatSubscription, storeKitActions } from './purchases'
export type { RevenueCatCustomerInfo, RevenueCatPurchases, StoreKitActionsOptions } from './purchases'
export type { ActionHandler, ActionKind, ActionResult, Attachment, Author, CancelReason, Conversation, ConversationStatus, DeviceInfo, Friction, KeyValueStorage, LocalAttachment, Message, Offer, Receipt, Status, Subscription, SupportAction, SupportConfig, SupportEventKind, SupportState, Trigger, Typing, UserInfo, WidgetConfig } from './client'
export type { Colors, Copy, SupportTheme } from './theme'
export { catalogs } from './theme'
export { nativeDevice, nativeStorage } from './native'
export { DEFAULT_SERVER } from './client'
