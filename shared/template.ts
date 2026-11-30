/**
 * Page templates: a page named `_template` holds the starting text for new pages in its
 * hierarchy. `開発/議事録/_template` applies to every page created under `開発/議事録/`
 * (at any depth); a top-level `_template` applies to the whole wiki. The nearest one wins.
 */
import { baseName, parentName } from './pageName.js'

export const TEMPLATE_PAGE = '_template'

export const isTemplateName = (name: string) => baseName(name) === TEMPLATE_PAGE

/** Template page names that may apply to `name`, nearest first. None for a template itself. */
export function templateCandidates(name: string): string[] {
  if (isTemplateName(name)) return []
  const out: string[] = []
  let p = parentName(name)
  while (p !== null) {
    out.push(`${p}/${TEMPLATE_PAGE}`)
    p = parentName(p)
  }
  out.push(TEMPLATE_PAGE)
  return out
}

/** The nearest existing template for a new page `name`, among `exists`. */
export function templateFor(name: string, exists: (n: string) => boolean): string | null {
  return templateCandidates(name).find(exists) ?? null
}

/** Where a template applies: its parent hierarchy, or null for the whole wiki. */
export const templateScope = (templateName: string) => parentName(templateName)

export interface TemplateVars {
  /** Full name of the new page. */
  name: string
  /** Display name of whoever creates it. */
  user: string
  now: number
  /** Minutes east of UTC of the creator's clock (JST: 540). */
  tzOffset: number
}

/**
 * Fill in the placeholders: {{title}} (last part of the name), {{path}} (full name),
 * {{parent}}, {{date}} (YYYY-MM-DD), {{time}} (HH:MM), {{user}}. Unknown ones are left as they are.
 */
export function expandTemplate(src: string, v: TemplateVars): string {
  const d = new Date(v.now + v.tzOffset * 60_000)
  const p2 = (n: number) => String(n).padStart(2, '0')
  const vars: Record<string, string> = {
    title: baseName(v.name),
    path: v.name,
    parent: parentName(v.name) ?? '',
    date: `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`,
    time: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`,
    user: v.user,
  }
  return src.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => vars[k] ?? m)
}

/** The creator's offset as sent by a browser (`-new Date().getTimezoneOffset()`); JST otherwise. */
export const tzOffsetOf = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 14 * 60 ? v : 540)
