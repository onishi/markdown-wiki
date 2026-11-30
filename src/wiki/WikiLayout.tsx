import { createPortal } from 'react-dom'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError, pageUrl, ROLE_LABEL, type Me, type PageSummary, type Role, type WikiSummary } from '../api'
import { buildTree, normalizePageName, type TreeNode } from '../../shared/pageName'
import { templateFor } from '../../shared/template'
import type { WikiResolver } from '../../shared/markdown/render'
import { useSession } from '../App'
import { Modal } from './Modal'
import { QuickOpen } from './QuickOpen'
import { Outline } from '../editor/Outline'
import { PublicPage } from './PublicPage'
import type { OutlineItem } from '../../shared/markdown/outline'
import { DESKTOP, useMedia } from '../useMedia'

/** Set by the page view so the sidebar can show its outline. */
export interface OutlineSource {
  source: string
  jump: (item: OutlineItem) => void
}

interface WikiCtxValue {
  wiki: WikiSummary
  role: Role
  canEdit: boolean
  pages: PageSummary[]
  aliases: { name: string; pageId: string }[]
  reloadPages: () => Promise<void>
  reloadWiki: () => Promise<void>
  resolveWiki: WikiResolver
  absoluteWiki: WikiResolver
  openNewPage: (prefill?: string) => void
  /** ⌘K page switcher */
  openQuick: () => void
  setOutline: (o: OutlineSource | null) => void
  /** Desktop header slots a view can fill (via portals): its title and its actions. null on phones. */
  header: { title: HTMLElement; actions: HTMLElement } | null
}
const WikiCtx = createContext<WikiCtxValue | null>(null)
export const useWiki = () => useContext(WikiCtx)!

/** A view's name in the desktop header (nothing on phones, where the view's own heading is enough). */
export function HeaderTitle({ children }: { children: React.ReactNode }) {
  const { header } = useWiki()
  return header ? createPortal(<span className="header-view">{children}</span>, header.title) : null
}

export function WikiLayout() {
  const { wid } = useParams()
  const nav = useNavigate()
  const [wiki, setWiki] = useState<WikiSummary | null>(null)
  const [wikis, setWikis] = useState<WikiSummary[]>([])
  const [pages, setPages] = useState<PageSummary[]>([])
  const [aliases, setAliases] = useState<{ name: string; pageId: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [noAccess, setNoAccess] = useState(false)
  const [newPage, setNewPage] = useState<string | null>(null)
  const [outline, setOutline] = useState<OutlineSource | null>(null)
  const desktop = useMedia(DESKTOP)
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null)
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null)

  const currentWid = useRef(wid)
  currentWid.current = wid
  const reloadPages = useCallback(async () => {
    const r = await api<{ pages: PageSummary[]; aliases: { name: string; pageId: string }[] }>('GET', `/api/wikis/${wid}/pages`)
    if (currentWid.current !== wid) return
    setPages(r.pages)
    setAliases(r.aliases)
  }, [wid])

  // The URL segment the shown `wiki` was loaded for (null while another one loads).
  const loadedFor = useRef<string | null>(null)
  const reloadWiki = useCallback(async () => {
    const r = await api<{ wiki: WikiSummary }>('GET', `/api/wikis/${wid}`)
    if (currentWid.current !== wid) return // switched away meanwhile
    loadedFor.current = wid!
    setWiki(r.wiki)
  }, [wid])

  // Moving to the canonical slug of the wiki already shown (or a slug change) is not a new wiki.
  const shownSlug = useRef<string | null>(null)
  shownSlug.current = wiki?.slug ?? null

  useEffect(() => {
    api<{ wikis: WikiSummary[] }>('GET', '/api/wikis').then((r) => setWikis(r.wikis))
    try {
      localStorage.setItem('mw:lastWiki', wid!)
    } catch {}
    if (shownSlug.current === wid) {
      loadedFor.current = wid
      return
    }
    loadedFor.current = null
    setWiki(null)
    setError(null)
    setNoAccess(false)
    reloadWiki().catch((e) => {
      setNoAccess(e instanceof ApiError && e.status === 404)
      setError(e instanceof ApiError && e.status === 404 ? 'この wiki は存在しないか、アクセス権がありません。' : '読み込みに失敗しました。')
    })
    reloadPages().catch(() => {})
  }, [wid, reloadPages, reloadWiki])

  // Old slugs and raw ids still open the wiki; show the canonical /w/<slug> URL.
  const loc = useLocation()
  useEffect(() => {
    // Only for the wiki loaded for this URL: right after switching wikis, `wiki` is
    // still the previous one and would send the user back to it.
    if (wiki && loadedFor.current === wid && wid !== wiki.slug) nav(loc.pathname.replace(`/w/${wid}`, `/w/${wiki.slug}`) + loc.search + loc.hash, { replace: true })
  }, [wiki, wid, loc, nav])

  const slug = wiki?.slug ?? wid!

  // Phone drawer: closes on navigation.
  const [drawer, setDrawer] = useState(false)
  useEffect(() => setDrawer(false), [loc.pathname])

  // ⌘K / Ctrl+K anywhere in the wiki (capture: the source editor stops key propagation).
  const [quick, setQuick] = useState(false)
  useEffect(() => {
    const isMac = /Mac/.test(navigator.platform)
    const h = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'k' && (isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && !e.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        setQuick((q) => !q)
      }
    }
    window.addEventListener('keydown', h, true)
    return () => window.removeEventListener('keydown', h, true)
  }, [])
  const known = useMemo(() => new Set([...pages.map((p) => p.name), ...aliases.map((a) => a.name)]), [pages, aliases])
  const resolveWiki = useCallback<WikiResolver>((t) => ({ href: pageUrl(slug, t), exists: known.has(t) }), [slug, known])
  const absoluteWiki = useCallback<WikiResolver>((t) => ({ href: location.origin + pageUrl(slug, t), exists: true }), [slug])

  if (error) {
    const msg = (
      <div className="center-msg">
        <p>{error}</p>
        <Link to="/">wiki 一覧へ</Link>
      </div>
    )
    // Not a member: the page may still be published.
    if (noAccess && loc.pathname.startsWith(`/w/${wid}/p/`)) return <PublicPage fallback={msg} />
    return msg
  }
  if (!wiki) return <div className="center-msg">読み込み中…</div>

  const role = wiki.role
  const value: WikiCtxValue = {
    wiki,
    role,
    canEdit: role !== 'viewer',
    pages,
    aliases,
    reloadPages,
    reloadWiki,
    resolveWiki,
    absoluteWiki,
    openNewPage: (prefill = '') => setNewPage(prefill),
    openQuick: () => setQuick(true),
    setOutline,
    header: desktop && titleSlot && actionsSlot ? { title: titleSlot, actions: actionsSlot } : null,
  }

  const createAndOpen = async (name: string, template = true) => {
    const n = normalizePageName(name)
    const exists = pages.find((p) => p.name === n)
    if (!exists) {
      try {
        await api('POST', `/api/wikis/${wid}/pages`, { name: n, content: '', template, tz: -new Date().getTimezoneOffset() })
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e
      }
      await reloadPages()
    }
    nav(pageUrl(slug, n))
  }

  return (
    <WikiCtx.Provider value={value}>
      <div className="layout">
        {desktop && (
          <header className="app-header" data-testid="app-header">
            <div className="app-header-wiki">
              <WikiSwitch wikis={wikis} />
            </div>
            <div className="app-header-title" ref={setTitleSlot} />
            <div className="app-header-actions" ref={setActionsSlot} />
            <button className="btn btn-small header-search" onClick={() => setQuick(true)} data-testid="quick-open" title="ページを開く・検索">
              ⌕ 検索 <kbd>{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'}K</kbd>
            </button>
          </header>
        )}
        <Sidebar wikis={wikis} outline={outline} open={drawer} desktop={desktop} />
        {drawer && <div className="drawer-back" onClick={() => setDrawer(false)} data-testid="drawer-back" />}
        <main className="main">
          {/* Phones: the sidebar becomes a drawer behind this bar. */}
          <div className="mobile-bar">
            <button className="icon-btn" onClick={() => setDrawer(true)} aria-label="メニューを開く" data-testid="open-drawer">
              ☰
            </button>
            <span className="mobile-title">{wiki.name}</span>
            <button className="icon-btn" onClick={() => setQuick(true)} aria-label="ページを開く" data-testid="mobile-quick">
              ⌕
            </button>
          </div>
          <Outlet />
        </main>
      </div>
      {newPage !== null && (
        <NewPageDialog
          initial={newPage}
          pages={pages}
          onClose={() => setNewPage(null)}
          onCreate={async (name, template) => {
            await createAndOpen(name, template)
            setNewPage(null)
          }}
        />
      )}
      {quick && (
        <QuickOpen
          wikiId={wiki.id}
          pages={pages}
          canEdit={value.canEdit}
          onClose={() => setQuick(false)}
          onOpen={(name) => (setQuick(false), nav(pageUrl(slug, name)))}
          onCreate={(name) => {
            setQuick(false)
            createAndOpen(name).catch(() => setNewPage(name))
          }}
        />
      )}
    </WikiCtx.Provider>
  )
}

/** The wiki's name; choosing another one switches wikis. With the viewer's role next to it. */
function WikiSwitch({ wikis }: { wikis: WikiSummary[] }) {
  const { wiki, role } = useWiki()
  const nav = useNavigate()
  return (
    <div className="sidebar-top">
      <select
        className="wiki-switch"
        value={wiki.slug}
        aria-label="wiki を切り替え"
        title="wiki を切り替え"
        onChange={(e) => (e.target.value === '__home' ? nav('/') : nav(`/w/${e.target.value}`))}
      >
        {wikis.map((w) => (
          <option key={w.id} value={w.slug}>
            {w.name}
          </option>
        ))}
        <option value="__home">＋ wiki 一覧・新規作成…</option>
      </select>
      <div className="role-badge" title="あなたの権限">
        {ROLE_LABEL[role]}
      </div>
    </div>
  )
}

function Sidebar({ wikis, outline, open, desktop }: { wikis: WikiSummary[]; outline: OutlineSource | null; open: boolean; desktop: boolean }) {
  const { wiki, pages, canEdit, openNewPage } = useWiki()
  const { me, logout } = useSession()
  const tree = useMemo(() => buildTree(pages), [pages])
  const [tab, setTab] = useState<'pages' | 'outline'>(() => {
    try {
      return localStorage.getItem('mw:sideTab') === 'pages' ? 'pages' : 'outline'
    } catch {
      return 'outline'
    }
  })
  const switchTab = (t: 'pages' | 'outline') => {
    setTab(t)
    try {
      localStorage.setItem('mw:sideTab', t)
    } catch {}
  }
  const showOutline = tab === 'outline' && !!outline

  return (
    <aside className={`sidebar ${open ? 'open' : ''}`} data-testid="sidebar">
      {/* Desktop: the wiki switch and search are in the header. */}
      {!desktop && <WikiSwitch wikis={wikis} />}
      {canEdit && (
        <button className="btn btn-block" onClick={() => openNewPage('')} data-testid="new-page">
          ＋ 新しいページ
        </button>
      )}
      <div className="side-tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'outline'} className={tab === 'outline' ? 'on' : ''} onClick={() => switchTab('outline')} data-testid="tab-outline">
          アウトライン
        </button>
        <button role="tab" aria-selected={tab === 'pages'} className={tab === 'pages' ? 'on' : ''} onClick={() => switchTab('pages')} data-testid="tab-pages">
          ページ
        </button>
      </div>
      {tab === 'outline' ? (
        <nav className="side-outline" aria-label="アウトライン">
          {showOutline ? <Outline source={outline!.source} onJump={outline!.jump} /> : <div className="muted small outline-empty">ページを開くと見出しが表示されます。</div>}
        </nav>
      ) : (
        <>
        <nav className="tree" aria-label="ページ階層">
          <NavLink end to={`/w/${wiki.slug}?list`} className="tree-home">
            すべてのページ
          </NavLink>
          {tree.length === 0 && <div className="muted small tree-empty">ページはまだありません</div>}
          <TreeList nodes={tree} />
        </nav>
        </>
      )}
      <div className="sidebar-bottom">
        <NavLink to={`/w/${wiki.slug}/changes`} className="side-link" data-testid="recent-changes">
          最近の更新
        </NavLink>
        <NavLink to={`/w/${wiki.slug}/files`} className="side-link" data-testid="attachments-link">
          添付ファイル
        </NavLink>
        <NavLink to={`/w/${wiki.slug}/settings`} className="side-link">
          共有設定・メンバー
        </NavLink>
        <a href="/help" target="_blank" rel="noopener" className="side-link" data-testid="help-link">
          ヘルプ
        </a>
        <UserMenu email={me.user.email} onLogout={logout} />
      </div>
    </aside>
  )
}

function TreeList({ nodes }: { nodes: TreeNode[] }) {
  return (
    <ul>
      {nodes.map((n) => (
        <TreeItem key={n.name} node={n} />
      ))}
    </ul>
  )
}

function TreeItem({ node }: { node: TreeNode }) {
  const { wiki, pages } = useWiki()
  const isPublished = !!node.pageId && !!pages.find((p) => p.id === node.pageId)?.publishedAt
  const loc = useLocation()
  const url = pageUrl(wiki.slug, node.name)
  const current = decodeURIComponent(loc.pathname) === decodeURIComponent(url)
  const inPath = decodeURIComponent(loc.pathname).startsWith(decodeURIComponent(url) + '/')
  const [open, setOpen] = useState(inPath)
  useEffect(() => {
    if (inPath) setOpen(true)
  }, [inPath])
  const expanded = open
  return (
    <li>
      <div className={`tree-row ${current ? 'current' : ''}`}>
        {node.children.length ? (
          <button className="tree-toggle" onClick={() => setOpen(!open)} aria-label={expanded ? '閉じる' : '開く'}>
            {expanded ? '▾' : '▸'}
          </button>
        ) : (
          <span className="tree-toggle" />
        )}
        <Link to={url} className={node.pageId ? '' : 'virtual'} title={node.pageId ? node.name : `${node.name}（本文なし）`}>
          {node.label}
        </Link>
        {isPublished && <span className="tree-pub" title="公開中" aria-label="公開中" />}
      </div>
      {expanded && node.children.length > 0 && <TreeList nodes={node.children} />}
    </li>
  )
}

function UserMenu({ email, onLogout }: { email: string; onLogout: () => void }) {
  const { me, setMe } = useSession()
  const [open, setOpen] = useState(false)
  const listMode = me.settings.listMode ?? 'list'
  const save = async (patch: Partial<Me['settings']>) => {
    const r = await api<{ settings: Me['settings'] }>('PUT', '/api/me/settings', patch)
    setMe({ ...me, settings: r.settings })
  }
  const setListMode = (m: 'list' | 'item') => save({ listMode: m })
  return (
    <div className="user-menu">
      <button className="side-link" onClick={() => setOpen(!open)} aria-expanded={open}>
        {email}
      </button>
      {open && (
        <div className="user-pop">
          <label className="small">
            リストの編集単位
            <select value={listMode} onChange={(e) => setListMode(e.target.value as 'list' | 'item')} data-testid="pref-list-mode">
              <option value="list">リスト全体</option>
              <option value="item">一項目とその配下</option>
            </select>
          </label>
          <label className="small">
            段落内の改行
            <select value={me.settings.softBreak ?? 'break'} onChange={(e) => save({ softBreak: e.target.value as 'break' | 'join' })} data-testid="pref-soft-break">
              <option value="break">改行として表示</option>
              <option value="join">GFM のまま空白を詰める</option>
            </select>
          </label>
          <button className="link-btn" onClick={onLogout}>
            ログアウト
          </button>
        </div>
      )}
    </div>
  )
}


function NewPageDialog({ initial, pages, onClose, onCreate }: { initial: string; pages: PageSummary[]; onClose: () => void; onCreate: (name: string, template: boolean) => Promise<void> }) {
  const [name, setName] = useState(initial)
  const [err, setErr] = useState<string | null>(null)
  const [useTemplate, setUseTemplate] = useState(true)
  const n = normalizePageName(name)
  const tpl = n ? templateFor(n, (t) => pages.some((p) => p.name === t)) : null
  return (
    <Modal title="新しいページ" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (!normalizePageName(name)) return setErr('ページ名を入力してください')
          try {
            await onCreate(name, useTemplate)
          } catch (e) {
            setErr(e instanceof ApiError && e.body?.error === 'invalid_name' ? 'このページ名は使えません（[ ] | # は使用不可）' : '作成に失敗しました')
          }
        }}
      >
        <input autoFocus className="input-block" value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 開発/API/認証" data-testid="new-page-name" />
        <p className="muted small">「/」で区切ると階層になります。親ページがなくても作成できます。</p>
        {tpl && (
          <label className="small new-page-template">
            <input type="checkbox" checked={useTemplate} onChange={(e) => setUseTemplate(e.target.checked)} data-testid="new-page-template" />
            テンプレート「{tpl}」から作る
          </label>
        )}
        {err && <p className="error small">{err}</p>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            キャンセル
          </button>
          <button type="submit" className="btn btn-primary">
            作成
          </button>
        </div>
      </form>
    </Modal>
  )
}
