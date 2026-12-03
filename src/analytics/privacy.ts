// On-device redaction shared by tap labels, error messages, custom props and network paths (PROTOCOL.md §7). Runs before
// anything is queued. Platform-free; the Swift and Flutter ports copy the rules and their order.

const RULES: [RegExp, string | ((m: string) => string)][] = [
  [/(\bhttps?:\/\/[^\s?#]*)[?#][^\s]*/gi, '$1'],
  [/\?[\w.%-]+=[^\s]*/g, ''],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 [token]'],
  [/\beyJ[\w-]{4,}\.[\w-]{4,}(?:\.[\w-]+)?/g, '[token]'],
  [/[^\s@<>()"',;:]+@[^\s@<>()"',;:]+/g, '[email]'],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]'],
  [/\b(?=[0-9a-f]*\d)[0-9a-f]{16,}\b/gi, '[id]'],
  [/\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{24,}/gi, '[token]'],
  [/\+?\(?\d[\d\s().-]{5,}\d/g, (m) => ((m.match(/\d/g)?.length ?? 0) < 7 ? m : /^\+|[()]|\d\s\d/.test(m) ? '[phone]' : '[n]')],
  [/\d{4,}/g, '[n]']
]

export function redact(s: string): string {
  let out = s
  for (const [re, to] of RULES) out = out.replace(re, to as string)
  return out
}

export const PII_KEY = /email|phone|name|token|password|address/i

const warned = new Set<string>()

// Custom props and identify traits: personal-data keys dropped (one dev warning per key), string values redacted, 3 levels deep.
export function cleanProps(props: Record<string, unknown> | undefined, dev = false, depth = 0): Record<string, unknown> | undefined {
  if (!props || typeof props !== 'object') return props
  const out: Record<string, unknown> = {}
  const val = (v: unknown): unknown => (typeof v === 'string' ? redact(v) : v && typeof v === 'object' ? (depth < 2 && !Array.isArray(v) ? cleanProps(v as Record<string, unknown>, dev, depth + 1) : undefined) : v)
  for (const k in props) {
    if (PII_KEY.test(k)) {
      if (dev && !warned.has(k)) {
        warned.add(k)
        console.warn('[shotik] dropped the prop "' + k + '": keys like email, phone, name, token, password or address never leave the device')
      }
      continue
    }
    const v = props[k]
    out[k] = Array.isArray(v) ? v.map(val) : val(v)
  }
  return out
}

// A testID as words for a label: startTrialButton, start-trial, plan_card.annual -> "Start trial button", "Start trial", "Plan card annual".
export function idWords(id: string): string {
  const w = id.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_.:/#]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
  return w.charAt(0).toUpperCase() + w.slice(1)
}

// Health filter (PROTOCOL.md §7): a label that mentions health becomes '[health]'. Runs after redact, on every tap and rage
// label, before it is queued; it can't be turned off. Terms match at a word start, case-insensitively; a term ending in *
// is a prefix, any other term is a whole word (an English plural -s / -es included). Russian stems are prefixes, with
// whole word forms where a stem would also hit everyday words (больше, весь, стоп, месячная подписка).
export const HEALTH_TERMS: readonly string[] = [
  'pain', 'painful', 'ache*', 'aching', 'symptom*', 'injur*', 'sore', 'боль', 'боли', 'болью', 'болей', 'болит*', 'больн*', 'симптом*', 'травм*',
  'diagnos*', 'disease*', 'illness*', 'medical condition*', 'health condition*', 'chronic*', 'fasciitis', 'arthritis', 'diabet*', 'диагноз*', 'болезн*', 'артрит*', 'фасциит*', 'диабет*',
  'medic*', 'pill', 'dose', 'dosage*', 'prescription*', 'лекарств*', 'таблет*', 'медикамент*',
  'heart rate', 'pulse', 'blood', 'glucose', 'insulin', 'blood pressure', 'weight', 'bmi', 'пульс*', 'давлен*', 'вес', 'веса', 'весу', 'весом', 'весе', 'кровь', 'крови', 'кровью', 'глюкоз*', 'инсулин*', 'имт',
  'pregnan*', 'menstrua*', 'period pain', 'ovulat*', 'fertil*', 'беремен*', 'месячные', 'месячных', 'месячными', 'овуляц*',
  'anxiety', 'anxious', 'depress*', 'therapy', 'therapist*', 'тревог*', 'тревожн*', 'депресс*', 'терапи*',
  'heel', 'foot', 'feet', 'arch', 'ankle', 'knee', 'hip', 'back pain', 'lower back', 'upper back', 'spine', 'пятк*', 'стопа', 'стопы', 'стопе', 'стопу', 'стопой', 'колен*', 'спин*', 'лодыж*', 'бедр*'
]

const WORD = 'a-z0-9а-яё_'
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')

// The filter as one regex: the built-in terms plus the app's healthTerms option.
export function healthPattern(extra: string[] = []): RegExp {
  const alt = HEALTH_TERMS.concat(extra)
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.replace(/\*$/, ''))
    .map((t) => (t.endsWith('*') ? esc(t.slice(0, -1)) : esc(t) + '(?:e?s)?(?![' + WORD + '])'))
  return new RegExp('(?:^|[^' + WORD + '])(?:' + alt.join('|') + ')')
}

const HEALTH = healthPattern()

export function healthLabel(label: string, re: RegExp = HEALTH): string {
  return re.test(label.toLowerCase()) ? '[health]' : label
}
