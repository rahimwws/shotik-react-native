// Minimal react-native stand-in for the Node unit tests: only what src/analytics/rn.tsx touches.

type Listener = (s: string) => void
const listeners = new Set<Listener>()

export const AppState = {
  currentState: 'active',
  addEventListener(_e: 'change', fn: Listener) {
    listeners.add(fn)
    return { remove: () => void listeners.delete(fn) }
  },
  emit(next: string) {
    AppState.currentState = next
    for (const fn of [...listeners]) fn(next)
  }
}

export const Dimensions = { get: (_: string) => ({ width: 400, height: 800 }) }
export const Linking = { addEventListener: () => ({ remove() {} }) }
export const Platform = { OS: 'ios', Version: '26.1' }
export const StyleSheet = { flatten: (s: unknown) => s }
export const View = 'View'
