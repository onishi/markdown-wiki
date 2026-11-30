import { test, expect, type Page, type Browser } from '@playwright/test'

let seq = 0
const uniq = (p: string) => `${p}${Date.now().toString(36)}${seq++}@example.com`

async function login(browser: Browser, email: string) {
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
  const page = await ctx.newPage()
  await page.goto(`/auth/dev-login?email=${encodeURIComponent(email)}&returnTo=/`)
  await expect(page.getByRole('heading', { name: 'Markdown Wiki' })).toBeVisible()
  return page
}

async function apiCall(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const r = await fetch(path, {
        method,
        headers: { 'content-type': 'application/json', 'x-requested-with': 'markdown-wiki' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: r.status, json: await r.json().catch(() => null) }
    },
    { method, path, body },
  )
}

async function createWiki(page: Page, name: string) {
  await page.getByTestId('new-wiki-name').fill(name)
  await page.getByRole('button', { name: 'wiki を作成' }).click()
  await expect(page.locator('.wiki-switch')).toHaveValue(/.+/)
  return page.url().split('/w/')[1].split('/')[0]
}

async function newPage(page: Page, name: string) {
  await page.getByTestId('new-page').click()
  await page.getByTestId('new-page-name').fill(name)
  await page.getByRole('button', { name: '作成', exact: true }).click()
  await expect(page.locator('.page-title')).toHaveText(name.split('/').pop()!)
}

/** Enter edit mode on an empty page / at the caret, replace the unit text, leave. */
async function writeBody(page: Page, text: string) {
  await page.getByTestId('doc').click()
  await page.keyboard.press('Enter')
  const ta = page.locator('[data-testid=src-editor] textarea')
  await expect(ta).toBeFocused()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(text)
  await page.keyboard.press('Escape')
}

const saved = (page: Page) => expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved', { timeout: 10000 })

test('create wiki and pages, autosave, wiki links, hierarchy, rename', async ({ browser }) => {
  const page = await login(browser, uniq('alice'))
  const wid = await createWiki(page, 'チーム wiki')
  await newPage(page, 'Home')
  await expect(page.locator('.placeholder')).toBeVisible()
  await writeBody(page, '# ようこそ\n\n詳細は [[開発/API/認証]] を参照。\n\n- a\n  - b\n')
  await saved(page)
  await expect(page.locator('a.wikilink.missing')).toHaveText('開発/API/認証')

  // persisted
  await page.reload()
  await expect(page.locator('[data-testid=doc] h1')).toHaveText('ようこそ')

  // line permalink inside the wiki
  await page.goto(page.url().split('#')[0] + '#L3')
  await expect.poll(() => page.evaluate(() => getSelection()!.toString())).toBe('詳細は 開発/API/認証 を参照。')

  // sidebar outline tab
  await page.getByTestId('tab-outline').click()
  await expect(page.getByTestId('outline').locator('button')).toHaveText(['ようこそ'])
  await page.getByRole('tab', { name: 'ページ' }).click()

  // follow a link to a missing page with one click, then create it
  await page.locator('a.wikilink').click()
  await expect(page.getByText('このページはまだ作成されていません。')).toBeVisible()
  await page.getByTestId('create-missing').click()
  await expect(page.locator('.page-title')).toHaveText('認証')
  await writeBody(page, '認証の説明')
  await saved(page)

  // hierarchy: parents exist only as virtual folders
  await expect(page.locator('.tree a.virtual', { hasText: '開発' })).toBeVisible()
  await expect(page.locator('.tree a.virtual', { hasText: 'API' })).toBeVisible()
  await page.locator('.tree a.virtual', { hasText: 'API' }).click()
  await expect(page.getByText('このページはまだ作成されていません。')).toBeVisible()
  await expect(page.locator('.children a')).toHaveText('認証')

  // search by page name (⌘K / the header button); the parent path is shown
  await page.getByTestId('quick-open').click()
  await page.getByTestId('quick-open-input').fill('認証')
  await expect(page.getByTestId('quick-open-list').locator('button').first()).toHaveText('開発/API/認証')
  await page.keyboard.press('Escape')

  // the Home link is no longer "missing"
  await page.goto(`/w/${wid}/p/Home`)
  await expect(page.locator('a.wikilink')).not.toHaveClass(/missing/)

  // rename without rewriting links: the old link keeps working through an alias
  await page.goto(`/w/${wid}/p/${encodeURI('開発/API/認証')}`)
  await page.getByTestId('page-menu').click()
  await page.getByTestId('rename').click()
  await page.getByTestId('rename-input').fill('設計/認証')
  await page.getByLabel(/を新しい名前に書き換える/).uncheck()
  await page.getByRole('button', { name: '変更', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(encodeURI('設計/認証').replace(/[/]/g, '\\/') + '$'))
  await page.goto(`/w/${wid}/p/Home`)
  await expect(page.locator('a.wikilink')).not.toHaveClass(/missing/)
  await page.locator('a.wikilink').click()
  await expect(page.locator('.page-title')).toHaveText('認証')
  await expect(page.getByText('「開発/API/認証」は「設計/認証」に名前が変わりました。')).toBeVisible()
  await expect(page.locator('[data-testid=doc]')).toContainText('認証の説明')
  await page.context().close()
})

test('permissions: outsiders blocked, viewers read and copy only', async ({ browser }) => {
  const owner = await login(browser, uniq('owner'))
  const wid = await createWiki(owner, 'Private')
  await newPage(owner, 'Secret')
  await writeBody(owner, '**秘密**の内容')
  await saved(owner)
  const pid = (await apiCall(owner, 'GET', `/api/wikis/${wid}/pages`)).json.pages[0].id

  const viewerEmail = uniq('viewer')
  const viewer = await login(browser, viewerEmail)
  await viewer.goto(`/w/${wid}/p/Secret`)
  await expect(viewer.getByText('この wiki は存在しないか、アクセス権がありません。')).toBeVisible()
  expect((await apiCall(viewer, 'GET', `/api/wikis/${wid}/pages/${pid}`)).status).toBe(404)
  expect((await apiCall(viewer, 'PUT', `/api/wikis/${wid}/pages/${pid}`, { content: 'x', baseVersion: 1 })).status).toBe(404)

  // invite as viewer (owner UI)
  await owner.goto(`/w/${wid}/settings`)
  await owner.getByTestId('invite-email').fill(viewerEmail)
  await owner.getByTestId('invite-role').selectOption('viewer')
  await owner.getByRole('button', { name: '招待' }).click()
  await expect(owner.getByText('招待中')).toBeVisible()

  await viewer.goto(`/w/${wid}/p/Secret`)
  await expect(viewer.locator('[data-testid=doc] strong')).toHaveText('秘密')
  await expect(viewer.getByTestId('new-page')).toHaveCount(0)
  await viewer.locator('[data-testid=doc] strong').click()
  await viewer.keyboard.press('Enter')
  await expect(viewer.getByTestId('src-editor')).toHaveCount(0)
  await expect(viewer.getByTestId('mode-bar')).toContainText('閲覧者のため編集できません')
  expect((await apiCall(viewer, 'PUT', `/api/wikis/${wid}/pages/${pid}`, { content: 'x', baseVersion: 1 })).status).toBe(403)
  expect((await apiCall(viewer, 'DELETE', `/api/wikis/${wid}/pages/${pid}`)).status).toBe(403)
  // copy is allowed
  await viewer.keyboard.press('ControlOrMeta+a')
  await viewer.keyboard.press('ControlOrMeta+c')
  const text = await viewer.evaluate(() => navigator.clipboard.readText())
  expect(text).toBe('秘密の内容')
  await owner.context().close()
  await viewer.context().close()
})

test('save failure keeps the text and can be retried', async ({ browser }) => {
  const page = await login(browser, uniq('saver'))
  const wid = await createWiki(page, 'Saves')
  await newPage(page, 'Doc')
  await page.route('**/api/wikis/*/pages/*', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 500, body: '{"error":"boom"}' }) : r.continue()))
  await writeBody(page, '失われてはいけない文章')
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'error', { timeout: 10000 })
  await expect(page.locator('[data-testid=doc]')).toContainText('失われてはいけない文章')
  // even a reload keeps it (local draft), and it is offered for saving
  await page.reload()
  await expect(page.locator('[data-testid=doc]')).toContainText('失われてはいけない文章')
  await page.unroute('**/api/wikis/*/pages/*')
  // The draft may already have been re-saved automatically; otherwise retry by hand.
  await page.getByTestId('retry-save').click({ timeout: 3000 }).catch(() => {})
  await saved(page)
  const pages = (await apiCall(page, 'GET', `/api/wikis/${wid}/pages`)).json.pages
  const p = (await apiCall(page, 'GET', `/api/wikis/${wid}/pages/${pages[0].id}`)).json.page
  expect(p.content).toBe('失われてはいけない文章')
  await page.context().close()
})

test('concurrent edits: conflict detected, nothing overwritten, merged', async ({ browser }) => {
  const a = await login(browser, uniq('a'))
  const wid = await createWiki(a, 'Conflicts')
  await newPage(a, 'Shared')
  await writeBody(a, '一行目\n\n二行目\n\n三行目')
  await saved(a)
  const bEmail = uniq('b')
  await apiCall(a, 'POST', `/api/wikis/${wid}/invitations`, { email: bEmail, role: 'editor' })
  const b = await login(browser, bEmail)
  await b.goto(`/w/${wid}/p/Shared`)
  await expect(b.locator('[data-testid=doc]')).toContainText('三行目')

  // B edits the first paragraph and saves
  await b.locator('[data-testid=doc] p', { hasText: '一行目' }).click()
  await b.keyboard.press('Enter')
  await b.keyboard.press('End')
  await b.keyboard.type('（Bが追記）')
  await b.keyboard.press('Escape')
  await saved(b)

  // A (stale) edits the last paragraph
  await a.locator('[data-testid=doc] p', { hasText: '三行目' }).click()
  await a.keyboard.press('Enter')
  await a.keyboard.press('End')
  await a.keyboard.type('（Aが追記）')
  await a.keyboard.press('Escape')
  await expect(a.getByRole('dialog', { name: '編集が競合しました' })).toBeVisible({ timeout: 10000 })
  await expect(a.getByTestId('conflict-mine')).toHaveValue(/Aが追記/)
  await expect(a.getByTestId('conflict-theirs')).toHaveValue(/Bが追記/)
  await expect(a.getByTestId('conflict-result')).toHaveValue('一行目（Bが追記）\n\n二行目\n\n三行目（Aが追記）')
  // B's version on the server was not overwritten
  const pid = (await apiCall(a, 'GET', `/api/wikis/${wid}/pages`)).json.pages[0].id
  expect((await apiCall(a, 'GET', `/api/wikis/${wid}/pages/${pid}`)).json.page.content).toBe('一行目（Bが追記）\n\n二行目\n\n三行目')
  await a.getByTestId('conflict-save').click()
  await saved(a)
  expect((await apiCall(a, 'GET', `/api/wikis/${wid}/pages/${pid}`)).json.page.content).toBe('一行目（Bが追記）\n\n二行目\n\n三行目（Aが追記）')
  await expect(a.locator('[data-testid=doc]')).toContainText('Bが追記')
  await a.context().close()
  await b.context().close()
})

test('top page: wiki URL without a page redirects there; page list stays reachable', async ({ browser }) => {
  const page = await login(browser, uniq('top'))
  const wid = await createWiki(page, 'トップ wiki')
  await newPage(page, 'はじめに')
  await newPage(page, 'メモ')
  await page.goto(`/w/${wid}/settings`)
  await page.getByTestId('top-page').selectOption({ label: 'はじめに' })
  await expect(page.getByText('トップページを変更しました。')).toBeVisible()

  await page.goto(`/w/${wid}`)
  await expect(page).toHaveURL(new RegExp(`/w/${wid}/p/${encodeURIComponent('はじめに')}$`))
  await expect(page.locator('.page-title')).toHaveText('はじめに')
  // Breadcrumb: the top page itself has no root crumb; other pages start from it.
  await expect(page.getByTestId('breadcrumb')).toHaveText('はじめに')
  await page.goto(`/w/${wid}/p/${encodeURIComponent('メモ')}`)
  await expect(page.getByTestId('breadcrumb')).toHaveText('はじめに/メモ')
  await page.getByTestId('breadcrumb').getByRole('link', { name: 'はじめに' }).click()
  await expect(page.locator('.page-title')).toHaveText('はじめに')

  // An empty page name (/w/<slug>/p/) also goes to the top page.
  await page.goto(`/w/${wid}/p/`)
  await expect(page).toHaveURL(new RegExp(`/p/${encodeURIComponent('はじめに')}$`))

  await page.getByTestId('tab-pages').click() // the sidebar opens on the outline
  await page.getByRole('link', { name: 'すべてのページ' }).click()
  await expect(page.getByRole('heading', { name: /すべてのページ/ })).toBeVisible()

  // Unset: back to the page list.
  await page.goto(`/w/${wid}/settings`)
  await page.getByTestId('top-page').selectOption('')
  await expect(page.getByText('トップページを変更しました。')).toBeVisible()
  await page.goto(`/w/${wid}`)
  await expect(page.getByRole('heading', { name: /すべてのページ/ })).toBeVisible()
  // Without a top page the wiki name (the header's first item) leads the path.
  await page.goto(`/w/${wid}/p/${encodeURIComponent('メモ')}`)
  await expect(page.getByTestId('breadcrumb')).toHaveText('メモ')
  await expect(page.getByTestId('app-header')).toContainText('トップ wiki')
  await expect(page.getByTestId('app-header')).toContainText('履歴') // page actions live in the header
})

test('wiki slug: /w/<slug>/p/<page> URLs; changing it keeps old URLs working', async ({ browser }) => {
  const page = await login(browser, uniq('slug'))
  const slug = `team-${Date.now().toString(36)}`
  await page.getByTestId('new-wiki-name').fill('スラッグ wiki')
  await page.getByTestId('new-wiki-slug').fill(slug)
  await page.getByRole('button', { name: 'wiki を作成' }).click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}$`))
  await newPage(page, '議事録')
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/${encodeURIComponent('議事録')}$`))

  // A raw wiki id is redirected to the slug URL.
  const id = (await apiCall(page, 'GET', `/api/wikis/${slug}`)).json.wiki.id
  await page.goto(`/w/${id}/p/${encodeURIComponent('議事録')}#L1`)
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/${encodeURIComponent('議事録')}#L1$`))

  // Change the slug in settings; the old URL forwards to the new one.
  await page.goto(`/w/${slug}/settings`)
  await page.getByTestId('wiki-slug').fill(`${slug}-new`)
  await page.getByTestId('wiki-slug').press('Enter')
  await expect(page.getByText('識別子を変更しました。')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}-new/settings$`))
  await page.goto(`/w/${slug}/p/${encodeURIComponent('議事録')}`)
  await expect(page).toHaveURL(new RegExp(`/w/${slug}-new/p/${encodeURIComponent('議事録')}$`))
  await expect(page.locator('.page-title')).toHaveText('議事録')

  // Duplicate slugs are rejected with a message.
  await page.goto('/')
  await page.getByTestId('new-wiki-name').fill('別の wiki')
  await page.getByTestId('new-wiki-slug').fill(`${slug}-new`)
  await page.getByRole('button', { name: 'wiki を作成' }).click()
  await expect(page.getByText(`識別子「${slug}-new」はすでに使われています。`)).toBeVisible()
  await page.context().close()
})

test('history: edit sessions with diffs, restore an older version', async ({ browser }) => {
  const alice = await login(browser, uniq('hist-a'))
  const wid = await createWiki(alice, '履歴 wiki')
  const bobEmail = uniq('hist-b')
  await apiCall(alice, 'POST', `/api/wikis/${wid}/invitations`, { email: bobEmail, role: 'editor' })
  await newPage(alice, 'Doc')
  await writeBody(alice, '最初の文章')
  await saved(alice)

  const bob = await login(browser, bobEmail)
  await bob.goto(alice.url())
  await expect(bob.locator('[data-testid=doc]')).toContainText('最初の文章')
  await writeBody(bob, 'ボブが書き換えた')
  await saved(bob)

  await alice.reload()
  await expect(alice.locator('[data-testid=doc]')).toContainText('ボブが書き換えた')
  await alice.getByTestId('history').click()
  const list = alice.getByTestId('history-list').locator('button:not(.link-btn)')
  await expect(list).toHaveCount(3) // bob, alice, creation
  await expect(alice.getByTestId('diff')).toContainText('ボブが書き換えた')
  await list.nth(1).click()
  await expect(alice.getByTestId('diff').locator('.diff-add')).toHaveText(/最初の文章/)
  await alice.getByTestId('restore').click()
  await expect(alice.locator('[data-testid=doc]')).toHaveText(/最初の文章/)
  await expect(alice.getByText(/の内容に戻しました/)).toBeVisible()
  await saved(alice)
  const pages = (await apiCall(alice, 'GET', `/api/wikis/${wid}/pages`)).json.pages
  const p = (await apiCall(alice, 'GET', `/api/wikis/${wid}/pages/${pages[0].id}`)).json.page
  expect(p.content).toBe('最初の文章')
  expect(p.version).toBe(4) // restoring adds a version; nothing is deleted
  await alice.context().close()
  await bob.context().close()
})

/** Paste a generated PNG into `selector` (a real ClipboardEvent carrying a File). */
async function pastePng(page: Page, selector: string, name = 'スクショ.png') {
  await page.evaluate(
    async ({ selector, name }) => {
      const c = document.createElement('canvas')
      c.width = 24
      c.height = 16
      const g = c.getContext('2d')!
      g.fillStyle = '#2f6feb'
      g.fillRect(0, 0, 24, 16)
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'))
      const dt = new DataTransfer()
      dt.items.add(new File([blob], name, { type: 'image/png' }))
      document.querySelector(selector)!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    },
    { selector, name },
  )
}

test('images: paste in edit mode and in display mode, served to members', async ({ browser }) => {
  const page = await login(browser, uniq('img'))
  const wid = await createWiki(page, '画像 wiki')
  await newPage(page, 'Pics')
  await writeBody(page, '画像の前の段落')
  await saved(page)

  // edit mode: paste at the caret
  await page.getByText('画像の前の段落').dblclick()
  const ta = page.locator('[data-testid=src-editor] textarea')
  await ta.evaluate((t: HTMLTextAreaElement) => t.setSelectionRange(3, 3)) // mid-line: 画像の|前の段落
  await pastePng(page, '[data-testid=src-editor] textarea')
  await expect(ta).toHaveValue(/^画像の\n!\[スクショ\]\(\/api\/wikis\/[0-9a-f-]+\/files\/[0-9a-f-]+\)\n前の段落$/)
  await page.keyboard.press('Escape')
  const img = page.locator('[data-testid=doc] img').first()
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(24)
  await saved(page)

  // display mode: paste goes on a new line below the caret's block
  await page.getByTestId('doc').click()
  await page.keyboard.press('ControlOrMeta+ArrowUp')
  await pastePng(page, '[data-testid=doc]', '二枚目.png')
  await expect(page.locator('[data-testid=src-editor] textarea')).toHaveValue(/!\[二枚目\]\(\/api\/wikis\//)
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-testid=doc] img')).toHaveCount(2)
  await saved(page)

  // members only
  const src = await img.getAttribute('src')
  const out = await login(browser, uniq('img-out'))
  expect((await out.request.get(src!)).status()).toBe(404)
  expect((await page.request.get(src!)).status()).toBe(200)
  void wid
  await page.context().close()
  await out.context().close()
})

test('quick open: Cmd/Ctrl+K finds pages by part of the name and can create one', async ({ browser }) => {
  const page = await login(browser, uniq('quick'))
  await createWiki(page, 'Quick wiki')
  await newPage(page, '開発/API/認証')
  await newPage(page, '議事録/2026-11')
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByTestId('quick-open-input')
  await expect(input).toBeFocused()
  await input.fill('認証')
  await expect(page.getByTestId('quick-open-list').locator('button').first()).toHaveText('開発/API/認証')
  await page.keyboard.press('Enter')
  await expect(page.locator('.page-title')).toHaveText('認証')

  // works while editing too; fuzzy match; ↓ + Enter
  await page.getByTestId('doc').click()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ControlOrMeta+k')
  await input.fill('gjr')
  await expect(page.getByTestId('quick-open-list').locator('button')).toHaveCount(1) // only the create row
  await input.fill('議 11')
  await page.keyboard.press('Enter')
  await expect(page.locator('.page-title')).toHaveText('2026-11')

  // create a new page from the switcher
  await page.keyboard.press('ControlOrMeta+k')
  await input.fill('新しい/メモ')
  await expect(page.getByTestId('quick-open-list').locator('button').last()).toHaveText('＋ 「新しい/メモ」を作成')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.locator('.page-title')).toHaveText('メモ')
  await page.context().close()
})

test('full-text search in ⌘K, backlinks, help page', async ({ browser }) => {
  const page = await login(browser, uniq('search'))
  await createWiki(page, 'Search wiki')
  await newPage(page, '手順')
  await writeBody(page, 'デプロイは Cloudflare Workers に出す。')
  await saved(page)
  await newPage(page, '索引')
  await writeBody(page, '- [[手順]] を見る')
  await saved(page)

  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByTestId('quick-open-input')
  await input.fill('workers デプロイ')
  const hit = page.getByTestId('quick-text-hit')
  await expect(hit).toHaveCount(1)
  await expect(hit).toContainText('手順')
  await expect(hit.locator('mark')).toHaveText(['デプロイ', 'Workers'])
  await expect(page.locator('.quick-section')).toHaveText('本文に含むページ')
  await page.keyboard.press('Enter') // first item: the only (body) hit
  await expect(page.locator('.page-title')).toHaveText('手順')

  await expect(page.getByTestId('backlinks')).toContainText('索引')
  await page.getByTestId('backlinks').getByRole('link', { name: '索引' }).click()
  await expect(page.locator('.page-title')).toHaveText('索引')
  await expect(page.getByTestId('backlinks')).toHaveCount(0)

  // help page opens in a new tab from the sidebar
  const [help] = await Promise.all([page.context().waitForEvent('page'), page.getByTestId('help-link').click()])
  await expect(help.getByTestId('help-page')).toContainText('本文の全文検索')
  await expect(help.getByTestId('help-page')).toContainText('直前の編集を取り消す')
  await page.context().close()
})

test('help page is readable without logging in', async ({ page }) => {
  await page.goto('/help#links')
  await expect(page.getByRole('heading', { name: 'Markdown Wiki の使い方' })).toBeVisible()
  await expect(page.locator('#links')).toBeInViewport()
})

test('AI suggestions: owner opts in, review the diff, adopt some changes, undo', async ({ browser }) => {
  const page = await login(browser, uniq('ai'))
  const slug = await createWiki(page, 'AI wiki')
  await newPage(page, 'Doc')
  await writeBody(page, 'first teh line\n\nsecond line')
  await saved(page)
  await expect(page.getByTestId('ai-button')).toHaveCount(0) // off until the owner enables it

  await page.goto(`/w/${slug}/settings`)
  await page.getByTestId('ai-enabled').click()
  await expect(page.getByTestId('ai-enabled')).toBeChecked()
  await expect(page.getByText('AI の提案を有効にしました。')).toBeVisible()
  await page.goto(`/w/${slug}/p/Doc`)

  // whole page: two hunks (typo fix, appended line); adopt only the typo fix
  await page.getByTestId('ai-button').click()
  await expect(page.getByTestId('ai-web')).toBeChecked() // on by default; remembered per browser
  await page.getByTestId('ai-web').uncheck()
  await page.getByRole('radio', { name: '誤字脱字だけ' }).click()
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-summary')).toHaveText('テスト用の提案（typo）')
  const hunks = page.getByTestId('ai-hunk')
  await expect(hunks).toHaveCount(2)
  await expect(hunks.first().locator('.ai-line.del')).toHaveText('first teh line')
  await expect(hunks.first().locator('.ai-line.add')).toHaveText('first the line')
  await hunks.nth(1).locator('input').uncheck()
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc')).toContainText('first the line')
  await expect(page.getByTestId('doc')).not.toContainText('AI 追記')
  await saved(page)

  // ⌘Z restores the text before the suggestion
  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.getByTestId('doc')).toContainText('first teh line')

  // selection: only the selected block is sent and replaced
  await page.getByText('second line').selectText()
  await page.getByTestId('ai-button').click()
  await expect(page.getByRole('radio', { name: /選択した部分/ })).toBeChecked()
  await page.getByRole('radio', { name: '短く' }).click()
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-summary')).toHaveText('テスト用の提案（auto, short）')
  await expect(page.getByTestId('ai-hunk')).toHaveCount(1)
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc')).toContainText('first teh line') // outside the selection: untouched
  await expect(page.getByTestId('doc')).toContainText('AI 追記')
  await saved(page)

  // while editing: the block being edited is the target; adopting types into the
  // source editor (still editing), and its own ⌘Z undoes it
  await page.getByText('first teh line').dblclick()
  const ta = page.locator('[data-testid=src-editor] textarea')
  await expect(ta).toHaveValue('first teh line')
  await page.getByTestId('ai-button').click()
  await expect(page.getByRole('radio', { name: /編集中の部分/ })).toBeChecked()
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-hunk')).toHaveCount(1) // the fix and the appended lines are adjacent
  await page.getByTestId('ai-apply').click()
  await expect(ta).toHaveValue('first the line\n\n（AI 追記）')
  await expect(ta).toBeFocused()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(ta).toHaveValue('first teh line')
  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(ta).toHaveValue('first the line\n\n（AI 追記）')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('src-editor')).toHaveCount(0)
  await expect(page.getByTestId('doc')).toContainText('first the line')
  await saved(page)

  // web: grounded sources come as one more hunk at the end
  await page.getByTestId('ai-button').click()
  await expect(page.getByTestId('ai-web')).not.toBeChecked()
  await page.getByTestId('ai-web').check()
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-summary')).toHaveText('テスト用の提案（auto, web）')
  await expect(page.getByTestId('ai-hunk').last()).toContainText('出典:')
  await expect(page.getByTestId('ai-hunk').last()).toContainText('- [example.com](https://example.com/source)')
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc').getByRole('link', { name: 'example.com' })).toHaveAttribute('href', 'https://example.com/source')
  await saved(page)

  // 誤情報の訂正: always looks things up; the length does not apply
  await page.getByTestId('ai-button').click()
  await page.getByTestId('ai-web').uncheck()
  await page.getByRole('radio', { name: '誤情報の訂正' }).click()
  await expect(page.getByTestId('ai-web')).toBeChecked()
  await expect(page.getByTestId('ai-web')).toBeDisabled()
  await expect(page.getByRole('radio', { name: '長く' })).toBeDisabled()
  await expect(page.getByTestId('ai-preset-hint')).toContainText('Google 検索で確かめて')
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-summary')).toHaveText('テスト用の提案（factcheck, web）')
  await expect(page.getByTestId('ai-hunk').last()).toHaveText(/^\s*出典:\s*- \[example\.com\]/) // sources: a hunk of their own
  await page.getByRole('button', { name: '採用しない' }).click()

  // streaming: the text shows up while it is written; it can be stopped
  await page.getByTestId('ai-button').click()
  await page.getByTestId('ai-instruction').fill('[slow]')
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-progress')).toContainText('テスト用の提案')
  await expect(page.getByTestId('ai-progress-text')).toContainText('first the line')
  await page.getByTestId('ai-stop').click()
  await expect(page.getByTestId('ai-progress')).toHaveCount(0)
  await expect(page.getByTestId('ai-run')).toBeEnabled()
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-progress-text')).toBeVisible()
  await expect(page.getByTestId('ai-summary')).toBeVisible()
  await page.getByRole('button', { name: '採用しない' }).click()

  // an empty page: write it from the title; its parent page is sent as background
  await newPage(page, 'Doc/Empty')
  await page.getByTestId('ai-button').click()
  await expect(page.getByTestId('ai-blank')).toContainText('空のページ')
  await expect(page.getByTestId('ai-wiki')).toBeChecked()
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-related')).toHaveText('参考にしたページ: 「Doc」')
  await expect(page.getByTestId('ai-hunk').first().locator('.ai-line.del')).toHaveCount(0)
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc')).toContainText('AI 追記')
  await saved(page)

  // recent changes: the adopted suggestion is marked, and the diff opens inline
  await page.getByTestId('recent-changes').click()
  const first = page.getByTestId('changes').locator('.changes-list > li').first()
  await expect(first.locator('.change-page')).toHaveText('Doc/Empty')
  await expect(first.locator('.tag-new')).toBeVisible()
  await expect(first.locator('.tag-ai')).toHaveText('AI の提案')
  await first.getByTestId('change-diff').click()
  await expect(first.locator('.diff-add')).toContainText(['（AI 追記）'])
  await expect(first.locator('.diff-del')).toHaveCount(0)
  await first.locator('.change-page').click()
  await expect(page.getByTestId('doc')).toContainText('AI 追記')
  // and in the page history
  await page.getByTestId('page-menu').click()
  await page.getByTestId('history').click()
  await expect(page.getByTestId('history-list').locator('.tag-ai').first()).toBeVisible()
  await page.context().close()
})

test('AI link suggestions: names of existing pages become [[links]], invented ones do not', async ({ browser }) => {
  const page = await login(browser, uniq('ailink'))
  const slug = await createWiki(page, 'Link wiki')
  await page.goto(`/w/${slug}/settings`)
  await page.getByTestId('ai-enabled').click()
  await expect(page.getByText('AI の提案を有効にしました。')).toBeVisible()
  await newPage(page, '用語集')
  await writeBody(page, '用語')
  await saved(page)
  await newPage(page, 'メモ')
  await writeBody(page, '詳しくは用語集を見る。')
  await saved(page)
  await page.getByTestId('ai-button').click()
  await page.getByRole('radio', { name: 'リンクを張る' }).click()
  await expect(page.getByRole('radio', { name: '長く' })).toBeDisabled()
  await page.getByTestId('ai-run').click()
  await expect(page.getByTestId('ai-link')).toHaveCount(1)
  await expect(page.getByTestId('ai-link')).toContainText('既存のページ')
  await expect(page.getByTestId('ai-link').locator('mark')).toHaveText('用語集')
  await expect(page.getByTestId('ai-dialog')).not.toContainText('存在しないページ') // made-up link dropped
  await page.getByTestId('ai-apply').click()
  await page.getByTestId('doc').getByRole('link', { name: '用語集' }).click()
  await expect(page).toHaveURL(new RegExp(`/w/${slug}/p/${encodeURIComponent('用語集')}$`))
  await page.context().close()
})

test('AI key terms: each suggested link, new pages included, is adopted one by one', async ({ browser }) => {
  const page = await login(browser, uniq('aikw'))
  const slug = await createWiki(page, 'Keyword wiki')
  await page.goto(`/w/${slug}/settings`)
  await page.getByTestId('ai-enabled').click()
  await expect(page.getByText('AI の提案を有効にしました。')).toBeVisible()
  await newPage(page, '用語集')
  await writeBody(page, '用語')
  await saved(page)
  await newPage(page, 'メモ')
  await writeBody(page, '特徴語は用語集にまとめる。')
  await saved(page)
  await page.getByTestId('ai-button').click()
  await page.getByRole('radio', { name: '特徴語をリンクに' }).click()
  await page.getByTestId('ai-run').click()
  const items = page.getByTestId('ai-link')
  await expect(items).toHaveCount(2)
  await expect(items.nth(0)).toContainText('特徴語')
  await expect(items.nth(0)).toContainText('新しいページ')
  await expect(items.nth(1)).toContainText('既存のページ')
  await expect(page.getByTestId('ai-dialog')).toContainText('2 語のリンク · 2 語を採用')
  await items.nth(1).getByRole('checkbox').uncheck()
  await expect(page.getByTestId('ai-dialog')).toContainText('2 語のリンク · 1 語を採用')
  await page.getByTestId('ai-apply').click()
  const doc = page.getByTestId('doc')
  await expect(doc.getByRole('link', { name: '特徴語' })).toBeVisible()
  await expect(doc.getByRole('link', { name: '用語集' })).toHaveCount(0)
  await saved(page)
  await page.context().close()
})

test('published page: the owner publishes it, anyone reads it at the same URL', async ({ browser }) => {
  const page = await login(browser, uniq('pub'))
  const slug = await createWiki(page, 'Public wiki')
  await newPage(page, '社外秘')
  await writeBody(page, 'ひみつ')
  await saved(page)
  await newPage(page, 'お知らせ')
  await writeBody(page, '# 営業時間\n\n平日 9 時から。[[社外秘]] と [[地図]] も参照。')
  await saved(page)
  await newPage(page, '地図')
  await writeBody(page, '駅から 5 分')
  await saved(page)
  const publish = async (name: string) => {
    await page.goto(`/w/${slug}/p/${encodeURIComponent(name)}`)
    await page.getByTestId('page-menu').click()
    await page.getByTestId('publish-menu').click()
    await page.getByTestId('publish').click()
    await expect(page.getByTestId('publish-url')).toHaveValue(new RegExp(`/w/${slug}/p/${name}$`))
    await page.getByRole('button', { name: '閉じる' }).click()
    await expect(page.getByTestId('public-badge')).toBeVisible()
  }
  await publish('地図')
  await publish('お知らせ')
  await expect(page.getByTestId('page-meta')).toContainText('更新')
  // listed in the settings, marked on the wiki home
  await page.goto(`/w/${slug}/settings`)
  await expect(page.getByTestId('published-pages').getByRole('link')).toHaveText(['お知らせ', '地図'])
  await page.goto(`/w/${slug}?list`)
  await expect(page.getByTestId('recent-pages').getByRole('link', { name: /お知らせ/ })).toContainText('公開')

  const anon = await (await browser.newContext()).newPage()
  await anon.goto(`/w/${slug}/p/${encodeURIComponent('お知らせ')}`)
  await expect(anon.getByTestId('public-page')).toBeVisible()
  await expect(anon.getByRole('heading', { name: '営業時間' })).toBeVisible()
  await expect(anon.getByText('Public wiki')).toBeVisible()
  const doc = anon.getByTestId('doc')
  await expect(doc.getByRole('link', { name: '社外秘' })).toHaveCount(0) // not published: plain text
  await expect(doc).toContainText('社外秘')
  await doc.getByRole('link', { name: '地図' }).click()
  await expect(anon.getByText('駅から 5 分')).toBeVisible()
  await expect(anon).toHaveURL(new RegExp(`/w/${slug}/p/${encodeURIComponent('地図')}$`))
  // not published: log in first
  await anon.goto(`/w/${slug}/p/${encodeURIComponent('社外秘')}`)
  await expect(anon).toHaveURL(/\/login\?returnTo=/)

  // a logged-in non-member sees the public view too
  const other = await login(browser, uniq('outsider'))
  await other.goto(`/w/${slug}/p/${encodeURIComponent('お知らせ')}`)
  await expect(other.getByTestId('public-page')).toBeVisible()
  await other.goto(`/w/${slug}/p/${encodeURIComponent('社外秘')}`)
  await expect(other.getByText('この wiki は存在しないか、アクセス権がありません。')).toBeVisible()

  // unpublish
  await page.goto(`/w/${slug}/p/${encodeURIComponent('お知らせ')}`)
  await page.getByTestId('public-badge').click()
  await page.getByTestId('unpublish').click()
  await page.getByRole('button', { name: '閉じる' }).click()
  await expect(page.getByTestId('public-badge')).toHaveCount(0)
  await anon.goto(`/w/${slug}/p/${encodeURIComponent('お知らせ')}`)
  await expect(anon).toHaveURL(/\/login\?returnTo=/)
  await page.context().close()
  await anon.context().close()
  await other.context().close()
})

test('task list: clicking a checkbox toggles it and rewrites the source', async ({ browser }) => {
  const page = await login(browser, uniq('task'))
  const slug = await createWiki(page, 'Task wiki')
  await newPage(page, 'TODO')
  await writeBody(page, '- [ ] one\n- [ ] two')
  await saved(page)
  const boxes = page.getByTestId('doc').locator('input[type=checkbox]')
  await expect(boxes).toHaveCount(2)
  await boxes.nth(1).click()
  await expect(boxes.nth(1)).toBeChecked()
  await expect(boxes.nth(0)).not.toBeChecked()
  await saved(page)
  await page.goto(`/w/${slug}/p/TODO`)
  await expect(boxes.nth(1)).toBeChecked() // persisted as "- [x] two"
  await boxes.nth(1).click()
  await expect(boxes.nth(1)).not.toBeChecked()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(boxes.nth(1)).toBeChecked()
  await saved(page)
  await page.context().close()
})

test('sidebar wiki switcher moves to the chosen wiki', async ({ browser }) => {
  const page = await login(browser, uniq('switch'))
  const a = await createWiki(page, 'Wiki A')
  await newPage(page, 'Only in A')
  await page.goto('/')
  const b = await createWiki(page, 'Wiki B')
  await expect(page).toHaveURL(new RegExp(`/w/${b}`))
  await page.getByTestId('tab-pages').click() // the sidebar opens on the outline
  await page.locator('.wiki-switch').selectOption(a)
  await expect(page).toHaveURL(new RegExp(`/w/${a}$`))
  await expect(page.locator('.wiki-switch')).toHaveValue(a)
  await expect(page.getByTestId('sidebar')).toContainText('Only in A')
  await page.locator('.wiki-switch').selectOption(b)
  await expect(page).toHaveURL(new RegExp(`/w/${b}$`))
  await expect(page.getByTestId('sidebar')).not.toContainText('Only in A')
  await page.context().close()
})

test('page header: … menu, ? shortcut list', async ({ browser }) => {
  const page = await login(browser, uniq('ui'))
  await createWiki(page, 'UI wiki')
  await newPage(page, 'Doc')
  await expect(page.getByTestId('rename')).toHaveCount(0) // tucked into the … menu
  await page.getByTestId('page-menu').click()
  await expect(page.getByRole('menuitem')).toHaveText(['子ページを作成', '子ページのテンプレート', '名前を変更', '公開する…', '削除'])
  // sidebar: outline first and selected by default
  await expect(page.getByRole('tab')).toHaveText(['アウトライン', 'ページ'])
  await expect(page.getByTestId('tab-outline')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem')).toHaveCount(0)
  await page.getByTestId('help-button').click()
  await expect(page.getByTestId('help')).toContainText('直前の編集を取り消す')
  await page.keyboard.press('Escape')
  await page.getByTestId('doc').click()
  await page.keyboard.press('?')
  await expect(page.getByTestId('help')).toBeVisible()
  await page.context().close()
})

test('phone: drawer sidebar, tap → 編集, 完了 button', async ({ browser }) => {
  const email = uniq('phone')
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await ctx.newPage()
  await page.goto(`/auth/dev-login?email=${encodeURIComponent(email)}&returnTo=/`)
  await createWiki(page, 'スマホ wiki')
  // sidebar is a drawer
  await expect(page.getByTestId('new-page')).not.toBeInViewport()
  await page.getByTestId('open-drawer').tap()
  await expect(page.getByTestId('new-page')).toBeInViewport()
  await page.getByTestId('new-page').tap()
  await page.getByTestId('new-page-name').fill('メモ')
  await page.getByRole('button', { name: '作成', exact: true }).tap()
  await expect(page.locator('.page-title')).toHaveText('メモ')
  await expect(page.getByTestId('new-page')).not.toBeInViewport() // closed on navigation
  // empty page: a tap starts writing; 完了 ends it (no Esc key on phones)
  await page.getByTestId('doc').tap()
  const ta = page.locator('[data-testid=src-editor] textarea')
  await expect(ta).toBeVisible()
  await ta.fill('スマホで書いた')
  await page.getByTestId('src-done').tap()
  await expect(ta).toHaveCount(0)
  await saved(page)
  // tapping text shows an 編集 button at the caret
  await page.getByText('スマホで書いた').tap()
  await page.getByTestId('tap-edit').tap()
  await expect(ta).toHaveValue('スマホで書いた')
  await page.getByTestId('src-done').tap()
  await expect(page.getByTestId('mode-bar')).toBeHidden()
  await ctx.close()
})

test('phone: select blocks from the left bars, edit with the toolbar', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  const page = await ctx.newPage()
  await page.goto(`/auth/dev-login?email=${encodeURIComponent(uniq('phone2'))}&returnTo=/`)
  await createWiki(page, 'スマホ選択')
  await page.getByTestId('open-drawer').tap()
  await page.getByTestId('new-page').tap()
  await page.getByTestId('new-page-name').fill('メモ')
  await page.getByRole('button', { name: '作成', exact: true }).tap()
  await page.getByTestId('doc').tap()
  const ta = page.locator('[data-testid=src-editor] textarea')
  await ta.fill('一つ目\n\n二つ目\n\n三つ目')
  await page.getByTestId('src-done').tap()
  await saved(page)

  // a bar per block, tappable on phones too; the selection bar takes over from shortcuts
  await expect(page.locator('.ln')).toHaveCount(3)
  await page.locator('.ln').nth(0).tap()
  const bar = page.getByTestId('sel-bar')
  await expect(bar).toContainText('1 ブロックを選択')
  await page.getByTestId('sel-down').tap()
  await expect(bar).toContainText('2 ブロックを選択')
  await page.locator('.ln').nth(2).tap() // tapping another bar adds up to it
  await expect(bar).toContainText('3 ブロックを選択')
  expect(page.url()).toMatch(/#L1-L5$/)
  await page.getByTestId('sel-clear').tap()
  await expect(bar).toHaveCount(0)

  // tap → 選択 picks the block at the caret; 編集 opens it with the caret at its end
  await page.getByText('二つ目').tap()
  await page.getByTestId('tap-select').tap()
  await expect(bar).toContainText('1 ブロックを選択')
  await page.getByTestId('sel-edit').tap()
  await expect(ta).toHaveValue('二つ目')
  await expect(page.getByTestId('touch-bar')).toBeVisible()
  await page.getByTestId('tb-task').tap()
  await page.getByTestId('tb-bold').tap()
  await page.keyboard.type('済')
  await expect(ta).toHaveValue('- [ ] 二つ目**済**')
  await page.getByTestId('tb-link').tap()
  await page.keyboard.type('メ')
  await page.getByTestId('wiki-complete').getByText('メモ').tap()
  await expect(ta).toHaveValue('- [ ] 二つ目**済[[メモ]]**')
  await page.getByTestId('src-done').tap()
  await expect(page.getByTestId('touch-bar')).toHaveCount(0)
  await saved(page)
  await ctx.close()
})

test('編集 buttons: the title edits the whole page, a heading edits its section', async ({ browser }) => {
  const page = await login(browser, uniq('headedit'))
  await createWiki(page, '節 wiki')
  await newPage(page, '節')
  await page.getByTestId('doc').click()
  await page.keyboard.press('Enter')
  const ta = page.locator('[data-testid=src-editor] textarea')
  await ta.fill('前書き\n\n## A\n\na1\n\n### A-1\n\na2\n\n## B\n\nb1')
  await page.keyboard.press('Escape')
  await saved(page)

  const buttons = page.getByTestId('head-edit')
  await expect(buttons).toHaveCount(3)
  await buttons.nth(0).click() // ## A: down to ## B, sub-sections included
  await expect(ta).toHaveValue('## A\n\na1\n\n### A-1\n\na2')
  await page.keyboard.type('!')
  await expect(ta).toHaveValue('## A!\n\na1\n\n### A-1\n\na2') // caret at the end of the heading line
  await page.getByTestId('edit-page').click() // while editing: finishes, then the whole page
  await expect(ta).toHaveValue('前書き\n\n## A!\n\na1\n\n### A-1\n\na2\n\n## B\n\nb1')
  await page.keyboard.press('Escape')
  await buttons.nth(2).click()
  await expect(ta).toHaveValue('## B\n\nb1')
  await page.keyboard.press('Escape')
  await saved(page)
  await page.context().close()
})

test('編集 buttons are not shown to viewers', async ({ browser }) => {
  const owner = await login(browser, uniq('heo'))
  const wid = await createWiki(owner, '閲覧 wiki')
  await newPage(owner, '見出し')
  await owner.getByTestId('doc').click()
  await owner.keyboard.press('Enter')
  await owner.locator('[data-testid=src-editor] textarea').fill('## 見出し')
  await owner.keyboard.press('Escape')
  await saved(owner)
  await expect(owner.getByTestId('head-edit')).toHaveCount(1)
  const viewerEmail = uniq('hev')
  await owner.goto(`/w/${wid}/settings`)
  await owner.getByTestId('invite-email').fill(viewerEmail)
  await owner.getByTestId('invite-role').selectOption('viewer')
  await owner.getByRole('button', { name: '招待' }).click()
  await expect(owner.getByText('招待中')).toBeVisible()
  const viewer = await login(browser, viewerEmail)
  await viewer.goto(`/w/${wid}/p/${encodeURIComponent('見出し')}`)
  await expect(viewer.locator('.page-title')).toHaveText('見出し')
  await expect(viewer.getByTestId('doc').locator('h2')).toHaveText('見出し')
  await expect(viewer.getByTestId('head-edit')).toHaveCount(0)
  await expect(viewer.getByTestId('edit-page')).toHaveCount(0)
  await expect(viewer.getByTestId('head-link')).toHaveCount(1) // links are for everyone
  await owner.context().close()
  await viewer.context().close()
})

test('code blocks with a language are syntax highlighted; the caret still maps into them', async ({ browser }) => {
  const page = await login(browser, uniq('hl'))
  await createWiki(page, 'hl wiki')
  await newPage(page, 'perl')
  await page.getByTestId('doc').click()
  await page.keyboard.press('Enter')
  const ta = page.locator('[data-testid=src-editor] textarea')
  await ta.fill('```perl\nmy $name = "world"; # greet\nprint "hello $name\\n";\n```\n\n```\nplain text\n```')
  await page.keyboard.press('Escape')
  await saved(page)
  const pre = page.locator('.doc pre').first()
  await expect(pre.locator('.hljs-keyword').first()).toHaveText('my')
  await expect(pre.locator('.hljs-comment')).toHaveText('# greet')
  await expect(page.locator('.doc pre').nth(1).locator('[class^=hljs]')).toHaveCount(0)
  // Clicking into a highlighted token and pressing Enter edits the block.
  await pre.locator('.hljs-comment').click()
  await page.keyboard.press('Enter')
  await expect(ta).toHaveValue('```perl\nmy $name = "world"; # greet\nprint "hello $name\\n";\n```')
  await page.keyboard.press('Escape')
  await page.context().close()
})

test('code copy button and heading links (copy, open at the heading)', async ({ browser }) => {
  const page = await login(browser, uniq('cp'))
  const slug = await createWiki(page, 'cp wiki')
  await newPage(page, 'コピー')
  const filler = Array.from({ length: 40 }, (_, i) => `段落 ${i}`).join('\n\n')
  await writeBody(page, `## はじめに\n\n\`\`\`sh\nnpm install\nnpm test\n\`\`\`\n\n${filler}\n\n## 使い方 の例\n\n本文\n\n## はじめに\n\n二つ目`)
  await saved(page)
  const clip = () => page.evaluate(() => navigator.clipboard.readText())

  await page.getByTestId('code-copy').click()
  await expect(page.getByTestId('code-copy')).toHaveAttribute('data-state', 'ok')
  expect(await clip()).toBe('npm install\nnpm test')

  const links = page.getByTestId('head-link')
  await expect(links).toHaveCount(3)
  await links.nth(1).click()
  const url = await clip()
  expect(decodeURIComponent(url)).toMatch(/\/p\/コピー#使い方-の例$/)
  await links.nth(2).click()
  expect(decodeURIComponent(await clip())).toMatch(/#はじめに-2$/) // same name: numbered

  // Opening the link scrolls to that heading.
  await page.goto('/')
  await page.goto(url)
  const h = page.getByTestId('doc').locator('h2', { hasText: '使い方 の例' })
  await expect(h).toBeInViewport()
  const top = await h.evaluate((el) => el.getBoundingClientRect().top)
  expect(top).toBeLessThan(200)

  // Published: same buttons, plain ids on the headings.
  await page.getByTestId('page-menu').click()
  await page.getByTestId('publish-menu').click()
  await page.getByTestId('publish').click()
  await page.getByRole('button', { name: '閉じる' }).click()
  const anon = await (await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })).newPage()
  await anon.goto(`/w/${slug}/p/${encodeURIComponent('コピー')}#${encodeURIComponent('使い方-の例')}`)
  const ph = anon.locator('h2#使い方-の例')
  await expect(ph).toBeInViewport()
  await anon.getByTestId('code-copy').click()
  await expect(anon.getByTestId('code-copy')).toHaveAttribute('data-state', 'ok')
  expect(await anon.evaluate(() => navigator.clipboard.readText())).toBe('npm install\nnpm test')
  await expect(anon.locator('h2#はじめに-2 .head-anchor')).toHaveAttribute('href', `#${encodeURIComponent('はじめに-2')}`)
  await anon.context().close()
  await page.context().close()
})

test('after opening a page from the sidebar, j moves the caret without clicking', async ({ browser }) => {
  const page = await login(browser, uniq('keys'))
  await createWiki(page, 'keys wiki')
  await newPage(page, '一')
  await writeBody(page, '一の一行目\n\n一の二行目')
  await saved(page)
  await newPage(page, '二')
  await writeBody(page, '二の一行目\n\n二の二行目')
  await saved(page)
  await page.getByTestId('tab-pages').click()
  await page.getByTestId('sidebar').getByRole('link', { name: '一', exact: true }).click()
  await expect(page.getByTestId('doc')).toContainText('一の一行目')
  await page.keyboard.press('j')
  await page.keyboard.press('Enter')
  await expect(page.locator('[data-testid=src-editor] textarea')).toHaveValue('一の二行目')
  await page.keyboard.press('Escape')
  await page.context().close()
})

test('empty page: 「AI にお任せで書く」 drafts it from the title in one click', async ({ browser }) => {
  const page = await login(browser, uniq('aidraft'))
  const wid = await createWiki(page, 'お任せ wiki')
  await page.goto(`/w/${wid}/settings`)
  await page.getByTestId('ai-enabled').click()
  await expect(page.getByTestId('ai-enabled')).toBeChecked()
  await newPage(page, 'メモ')
  await writeBody(page, '関係ない段落\n\n空き について少し書いておく')
  await saved(page)
  await newPage(page, '空き')
  await page.getByTestId('ai-draft').click()
  await expect(page.getByTestId('ai-summary')).toBeVisible() // started without pressing run
  // a page that talks about the subject (without linking) is sent as background
  await expect(page.getByTestId('ai-related')).toContainText('「メモ」')
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc')).toContainText('AI 追記')
  await saved(page)
  await expect(page.getByTestId('ai-draft')).toHaveCount(0) // not empty any more
  await page.context().close()
})

test('「AI にお任せで書く」 is not offered when AI is off for the wiki', async ({ browser }) => {
  const page = await login(browser, uniq('aidraft-off'))
  await createWiki(page, 'AI なし wiki')
  await newPage(page, '空き')
  await expect(page.getByTestId('doc')).toContainText('空のページです')
  await expect(page.getByTestId('ai-draft')).toHaveCount(0)
  await page.context().close()
})

test('a page that does not exist yet can be created and drafted by the AI in one click', async ({ browser }) => {
  const page = await login(browser, uniq('aidraft-missing'))
  const wid = await createWiki(page, '未作成 wiki')
  await page.goto(`/w/${wid}/settings`)
  await page.getByTestId('ai-enabled').click()
  await expect(page.getByTestId('ai-enabled')).toBeChecked()
  await newPage(page, 'メモ')
  await writeBody(page, 'くわしくは [[用語集]] を見る')
  await saved(page)
  await page.goto(`/w/${wid}/p/${encodeURIComponent('用語集')}`)
  await expect(page.getByTestId('create-missing')).toBeVisible()
  await page.getByTestId('create-missing-ai').click()
  await expect(page.getByTestId('ai-summary')).toBeVisible() // the page exists and the AI started on its own
  await expect(page.getByTestId('ai-related')).toContainText('「メモ」') // the linking page is background
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc')).toContainText('AI 追記')
  await saved(page)
  await page.context().close()
})

test('templates: a hierarchy\'s _template starts new pages there, and the AI writes along it', async ({ browser }) => {
  const page = await login(browser, uniq('tpl'))
  const wid = await createWiki(page, 'テンプレ wiki')
  await page.goto(`/w/${wid}/settings`)
  await page.getByTestId('ai-enabled').click()
  await expect(page.getByTestId('ai-enabled')).toBeChecked()
  // the menu leads to the hierarchy's template page
  await newPage(page, '議事録')
  await page.getByTestId('page-menu').click()
  await page.getByTestId('child-template').click()
  await page.getByTestId('create-missing').click()
  await expect(page.getByTestId('template-note')).toContainText('「議事録」の下')
  await writeBody(page, '## 決定事項 {{title}}\n\n- (記入)')
  await saved(page)
  // a new page under it starts from the template (the dialog says so)
  await page.getByTestId('new-page').click()
  await page.getByTestId('new-page-name').fill('議事録/定例')
  await expect(page.getByTestId('new-page-template')).toBeChecked()
  await page.getByRole('button', { name: '作成', exact: true }).click()
  await expect(page.getByTestId('doc')).toContainText('決定事項 定例')
  // … and the AI can fill it in
  await page.getByTestId('ai-fill').click()
  await expect(page.getByTestId('ai-summary')).toContainText('fill')
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc')).toContainText('AI 追記')
  await saved(page)
  await expect(page.getByTestId('ai-fill')).toHaveCount(0)
  // unchecking gives an empty page
  await page.getByTestId('new-page').click()
  await page.getByTestId('new-page-name').fill('議事録/白紙')
  await page.getByTestId('new-page-template').click()
  await page.getByRole('button', { name: '作成', exact: true }).click()
  await expect(page.getByTestId('doc')).toContainText('空のページです')
  // 「AI に書いてもらう」 on a missing page: the AI writes along the hierarchy's template
  await page.goto(`/w/${wid}/p/${encodeURIComponent('議事録/週次')}`)
  await expect(page.locator('.missing-template')).toContainText('議事録/_template')
  await page.getByTestId('create-missing-ai').click()
  await expect(page.getByTestId('ai-template')).toHaveValue('議事録/_template')
  await expect(page.getByTestId('ai-summary')).toContainText('テンプレート「議事録/_template」を使いました')
  await page.getByTestId('ai-apply').click()
  await expect(page.getByTestId('doc')).toContainText('決定事項 週次')
  await saved(page)
  // settings list the templates
  await page.goto(`/w/${wid}/settings`)
  await expect(page.getByTestId('template-row')).toContainText('「議事録」の下')
  await page.context().close()
})

test('without AI, a missing page offers only the plain create button', async ({ browser }) => {
  const page = await login(browser, uniq('aidraft-missing-off'))
  const wid = await createWiki(page, 'AI なし wiki')
  await page.goto(`/w/${wid}/p/${encodeURIComponent('まだない')}`)
  await expect(page.getByTestId('create-missing')).toBeVisible()
  await expect(page.getByTestId('create-missing-ai')).toHaveCount(0)
  await page.context().close()
})

/** Upload a generated PNG through the API; returns its URL. */
async function uploadPng(page: Page, wid: string, name: string) {
  return page.evaluate(
    async ({ wid, name }) => {
      const c = document.createElement('canvas')
      c.width = 8
      c.height = 8
      c.getContext('2d')!.fillRect(0, 0, 8, 8)
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'))
      const r = await fetch(`/api/wikis/${wid}/files?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob, headers: { 'x-requested-with': 'markdown-wiki' } })
      return ((await r.json()) as { file: { url: string } }).file.url
    },
    { wid, name },
  )
}

test('attachments: every file with the pages that use it; unused ones can be listed', async ({ browser }) => {
  const page = await login(browser, uniq('files'))
  const wid = await createWiki(page, '添付 wiki')
  await newPage(page, 'Pics')
  const used = await uploadPng(page, wid, '使う.png')
  await uploadPng(page, wid, '余り.png')
  await writeBody(page, `![使う](${used})`)
  await saved(page)

  await page.getByTestId('attachments-link').click()
  await expect(page.locator('.page-title')).toHaveText('添付ファイル')
  const rows = page.getByTestId('file-row')
  await expect(rows).toHaveCount(2)
  await expect(rows.filter({ hasText: '使う.png' }).getByTestId('file-refs')).toHaveText(/使っているページ:\s*Pics/)
  await expect(rows.filter({ hasText: '余り.png' }).getByTestId('file-refs')).toHaveText('どのページからも使われていません')
  await page.getByTestId('files-unused').click()
  await expect(rows).toHaveCount(1)
  await expect(rows).toContainText('余り.png')
  await page.getByText('すべて', { exact: true }).click()
  await rows.filter({ hasText: '使う.png' }).getByRole('link', { name: 'Pics' }).click()
  await expect(page.locator('.page-title')).toHaveText('Pics')
  await page.context().close()
})

test('pages not updated for half a year are marked; the page list can be sorted oldest first', async ({ browser }) => {
  const page = await login(browser, uniq('stale'))
  const wid = await createWiki(page, '古い wiki')
  await newPage(page, '古いメモ')
  await writeBody(page, '昔の話')
  await saved(page)
  await expect(page.getByTestId('stale')).toHaveCount(0)
  // A year later (the browser's clock; the page itself was saved today).
  await page.clock.install({ time: Date.now() + 400 * 86400_000 })
  await page.reload()
  await expect(page.getByTestId('stale')).toHaveText('1 年以上更新されていません')
  await page.goto(`/w/${wid}?list`)
  await expect(page.getByTestId('all-pages').locator('.list-meta.stale')).toHaveCount(1)
  await expect(page.getByText('（うち半年以上更新なし 1）')).toBeVisible()
  await page.getByTestId('order-old').click()
  await expect(page.getByTestId('all-pages').locator('.list-leaf').first()).toHaveText('古いメモ')
  await page.context().close()
})

test('MCP: an app connects through login + consent, uses the tools, and can be revoked in settings', async ({ browser }) => {
  const REDIRECT = 'https://client.example/callback'
  const owner = await login(browser, uniq('mcp'))
  const wid = await createWiki(owner, 'MCP wiki')
  await newPage(owner, 'メモ')
  await writeBody(owner, 'MCP から読む本文')
  await saved(owner)
  const slug = owner.url().split('/w/')[1].split('/')[0]
  const email = await owner.evaluate(async () => (await (await fetch('/api/me')).json()).user.email as string)

  // An MCP client registers itself and sends the user to /oauth/authorize (fresh browser: not logged in).
  const base = new URL(owner.url()).origin
  const reg = await owner.request.post('/oauth/register', { data: { client_name: 'テストアプリ', redirect_uris: [REDIRECT] } })
  const clientId = (await reg.json()).client_id
  const verifier = 'x'.repeat(48)
  const challenge = await owner.evaluate(async (v) => {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))
    return btoa(String.fromCharCode(...d)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }, verifier)
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's1', resource: `${base}/mcp/${slug}` })

  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  let callback = ''
  await page.route('https://client.example/**', (r) => ((callback = r.request().url()), r.fulfill({ body: 'ok' })))
  await page.goto(`/oauth/authorize?${q}`)
  await expect(page).toHaveURL(/\/login\?returnTo=/)
  await page.getByTestId('dev-email').fill(email)
  await page.getByRole('button', { name: '開発用ログイン' }).click()
  await expect(page.getByTestId('connect-client')).toHaveText('テストアプリ')
  await expect(page.getByTestId('connect-wiki')).toHaveText('MCP wiki')
  await expect(page.getByTestId('connect-write')).toBeChecked()
  await page.getByTestId('connect-approve').click()
  await expect.poll(() => callback).toContain('code=')
  const back = new URL(callback)
  expect(back.searchParams.get('state')).toBe('s1')

  const tok = await (
    await page.request.post('/oauth/token', { form: { grant_type: 'authorization_code', code: back.searchParams.get('code')!, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier } })
  ).json()
  const mcp = async (method: string, params?: unknown) =>
    (await page.request.post(`/mcp/${slug}`, { headers: { authorization: `Bearer ${tok.access_token}` }, data: { jsonrpc: '2.0', id: 1, method, params } })).json()
  expect((await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } })).result.serverInfo.title).toBe('Markdown Wiki「MCP wiki」')
  const read = await mcp('tools/call', { name: 'read_page', arguments: { name: 'メモ' } })
  expect(read.result.content[0].text).toContain('MCP から読む本文')
  await mcp('tools/call', { name: 'edit_page', arguments: { name: 'メモ', old_text: '', new_text: 'AI が足した行' } })

  // The change shows up for the owner (history says MCP); the app is listed in settings.
  await owner.goto(`/w/${wid}/p/メモ`)
  await expect(owner.getByTestId('doc')).toContainText('AI が足した行')
  await owner.goto(`/w/${wid}/changes`)
  await expect(owner.getByTestId('changes')).toContainText('MCP')
  await owner.goto(`/w/${wid}/settings`)
  await expect(owner.getByTestId('mcp-url')).toHaveText(`${base}/mcp/${slug}`)
  await expect(owner.getByTestId('mcp-grants')).toContainText('テストアプリ')
  await expect(owner.getByTestId('mcp-grants')).toContainText('読み書き')
  owner.once('dialog', (d) => d.accept())
  await owner.getByTestId('mcp-revoke').click()
  await expect(owner.getByTestId('mcp-grants')).toHaveCount(0)
  expect((await page.request.post(`/mcp/${slug}`, { headers: { authorization: `Bearer ${tok.access_token}` }, data: { jsonrpc: '2.0', id: 2, method: 'ping' } })).status()).toBe(401)

  // The owner can turn MCP off for the wiki.
  owner.once('dialog', (d) => d.accept())
  await owner.getByTestId('mcp-enabled').click()
  await expect(owner.getByTestId('mcp-disabled')).toBeVisible()
  await expect(owner.getByTestId('mcp-url')).toHaveCount(0)
  await owner.reload()
  await expect(owner.getByTestId('mcp-enabled')).not.toBeChecked()
  await owner.getByTestId('mcp-enabled').click()
  await expect(owner.getByTestId('mcp-url')).toBeVisible()
  await ctx.close()
  await owner.context().close()
})
