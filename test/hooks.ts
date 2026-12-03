// Loads the SDK sources under plain Node: extensionless (Metro style) imports resolve to .ts/.tsx, .tsx is type-stripped,
// and react-native resolves to a small stub.

import { registerHooks } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react-native') return next(new URL('./stubs/react-native.ts', import.meta.url).href, ctx)
    if (spec.startsWith('.') && !/\.[cm]?[jt]sx?$/.test(spec) && ctx.parentURL?.includes('/sdk/')) {
      for (const ext of ['.ts', '.tsx']) {
        const url = new URL(spec + ext, ctx.parentURL)
        if (existsSync(fileURLToPath(url))) return next(url.href, ctx)
      }
    }
    return next(spec, ctx)
  },
  load(url, ctx, next) {
    if (url.endsWith('.tsx')) return { format: 'module-typescript', source: readFileSync(fileURLToPath(url), 'utf8'), shortCircuit: true }
    return next(url, ctx)
  }
})
