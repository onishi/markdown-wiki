import { describe, it, expect } from 'vitest'
import { expandTemplate, templateCandidates, templateFor } from '../shared/template'
import { buildPrompt, type Reviser, type ReviseRequest } from '../server/ai'
import { openDb } from '../server/db-node'
import { createApp } from '../server/app'

describe('templates', () => {
  it('looks for the nearest _template up the hierarchy', () => {
    expect(templateCandidates('開発/議事録/2026-01')).toEqual(['開発/議事録/_template', '開発/_template', '_template'])
    expect(templateCandidates('トップ')).toEqual(['_template'])
    expect(templateCandidates('開発/_template')).toEqual([])
    const has = new Set(['_template', '開発/_template'])
    expect(templateFor('開発/議事録/2026-01', (n) => has.has(n))).toBe('開発/_template')
    expect(templateFor('雑記', (n) => has.has(n))).toBe('_template')
    expect(templateFor('雑記', () => false)).toBeNull()
  })

  it('fills in placeholders in the creator\'s time zone', () => {
    const now = Date.UTC(2026, 0, 31, 16, 5) // 2026-02-01 01:05 in Japan
    const v = { name: '開発/議事録/定例', user: '大西', now, tzOffset: 540 }
    expect(expandTemplate('# {{title}} / {{ path }} / {{parent}}\n{{date}} {{time}} {{user}} {{unknown}}', v)).toBe(
      '# 定例 / 開発/議事録/定例 / 開発/議事録\n2026-02-01 01:05 大西 {{unknown}}',
    )
    expect(expandTemplate('{{date}}', { ...v, tzOffset: 0 })).toBe('2026-01-31')
  })

  it('puts a named template or the candidates in the prompt for an empty page', () => {
    const base = { wikiName: 'W', pageName: '議事録/定例', page: '', start: 0, end: 0, preset: 'auto' as const, instruction: '' }
    const one = buildPrompt({ ...base, template: { name: '議事録/_template', content: '## 参加者\n\n## 決定事項' } })
    expect(one).toContain('【テンプレート】')
    expect(one).toContain('<template name="議事録/_template">\n## 参加者')
    const many = buildPrompt({ ...base, templates: [{ name: '_template', content: '## 概要' }, { name: '製品/_template', content: '## 仕様' }] })
    expect(many).toContain('【テンプレート候補】')
    expect(many).toContain('<template name="製品/_template">')
    // not for a page that already has text
    const filled = buildPrompt({ ...base, page: 'x', end: 1, template: { name: '_template', content: '## 概要' } })
    expect(filled).not.toContain('<template')
  })
})

describe('templates API', () => {
  async function setup(ai?: Reviser) {
    const app = createApp(openDb(':memory:'), { appOrigin: 'http://localhost:5173', devLogin: true, secureCookies: false, ai })
    const res = await app.request('/auth/dev-login?email=o@example.com')
    const cookie = res.headers.get('set-cookie')!.split(';')[0]
    return async (method: string, path: string, body?: unknown) => {
      const r = await app.request(path, {
        method,
        headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'markdown-wiki' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: r.status, json: (await r.json().catch(() => null)) as any }
    }
  }

  it('starts a new page from the nearest template when asked', async () => {
    const call = await setup()
    const w = (await call('POST', '/api/wikis', { name: 'W' })).json.wiki
    const pages = `/api/wikis/${w.id}/pages`
    await call('POST', pages, { name: '_template', content: '## 概要\n\n{{title}}' })
    await call('POST', pages, { name: '議事録/_template', content: '## {{date}} {{title}}\n\n記入: {{user}}' })
    const a = (await call('POST', pages, { name: '議事録/定例', content: '', template: true, tz: 540 })).json
    expect(a.template).toBe('議事録/_template')
    expect(a.page.content).toMatch(/^## \d{4}-\d\d-\d\d 定例\n\n記入: \S/)
    const b = (await call('POST', pages, { name: '雑記', content: '', template: true })).json
    expect(b.page.content).toBe('## 概要\n\n雑記')
    // without the flag, with text, or for a template itself: as given
    expect((await call('POST', pages, { name: 'メモ', content: '' })).json.page.content).toBe('')
    expect((await call('POST', pages, { name: '手書き', content: 'x', template: true })).json.page.content).toBe('x')
    expect((await call('POST', pages, { name: '製品/_template', content: '', template: true })).json.page.content).toBe('')
    // the history says where the text came from
    const revs = (await call('GET', `${pages}/${a.page.id}/revisions`)).json
    expect(JSON.stringify(revs)).toContain('"via":"template"')
  })

  it('hands the AI the chosen template, or every template for 「おまかせ」', async () => {
    const seen: ReviseRequest[] = []
    const call = await setup(async (r) => (seen.push(r), { revised: 'x', summary: 's' }))
    const w = (await call('POST', '/api/wikis', { name: 'W' })).json.wiki
    await call('PATCH', `/api/wikis/${w.id}`, { aiEnabled: true })
    const pages = `/api/wikis/${w.id}/pages`
    await call('POST', pages, { name: '議事録/_template', content: '## {{title}} の決定事項' })
    await call('POST', pages, { name: '_template', content: '## 概要' })
    const p = (await call('POST', pages, { name: '議事録/定例', content: '' })).json.page
    const url = `${pages}/${p.id}/ai/revise`
    expect((await call('POST', url, { content: '', template: '議事録/_template' })).status).toBe(200)
    expect(seen[0].template).toEqual({ name: '議事録/_template', content: '## 定例 の決定事項' })
    await call('POST', url, { content: '', template: 'auto' })
    expect(seen[1].templates?.map((t) => t.name).sort()).toEqual(['_template', '議事録/_template'])
    // not a template page, nothing chosen, or a page with text: no template
    await call('POST', url, { content: '', template: '議事録/定例' })
    await call('POST', url, { content: '' })
    await call('POST', url, { content: 'abc', template: '_template' })
    expect(seen.slice(2).map((r) => [r.template, r.templates])).toEqual([[undefined, undefined], [undefined, undefined], [undefined, undefined]])
  })
})
