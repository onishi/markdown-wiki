import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiError, pageUrl, ROLE_LABEL, type Role } from '../api'
import { PageName } from './WikiHome'
import { useSession } from '../App'
import { useWiki, HeaderTitle } from './WikiLayout'
import { Modal } from './Modal'
import { McpSettings } from './McpSettings'
import { normalizeSlug, validateSlug } from '../../shared/wikiSlug'
import { isTemplateName, TEMPLATE_PAGE, templateScope } from '../../shared/template'

interface Member {
  userId: string
  email: string
  name: string
  role: Role
}
interface Invitation {
  email: string
  role: Role
}

const ERRORS: Record<string, string> = {
  last_owner: 'オーナーが一人もいなくなるため変更できません。',
  already_member: 'すでにメンバーです。',
  invalid_email: 'メールアドレスが正しくありません。',
  forbidden: '権限がありません。',
  slug_taken: 'その識別子はすでに使われています。',
  invalid_slug: '識別子は半角英小文字・数字・ハイフンで 2〜32 文字にしてください。',
}

export function WikiSettings() {
  const { wiki, role, pages, reloadWiki } = useWiki()
  const { me } = useSession()
  const nav = useNavigate()
  const isOwner = role === 'owner'
  const [members, setMembers] = useState<Member[]>([])
  const [invites, setInvites] = useState<Invitation[]>([])
  const [email, setEmail] = useState('')
  const [newRole, setNewRole] = useState<Role>('editor')
  const [msg, setMsg] = useState<string | null>(null)
  const [name, setName] = useState(wiki.name)
  const [slug, setSlug] = useState(wiki.slug)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const published = pages.filter((p) => p.publishedAt).sort((a, b) => a.name.localeCompare(b.name, 'ja'))

  const load = useCallback(async () => {
    const r = await api<{ members: Member[]; invitations: Invitation[] }>('GET', `/api/wikis/${wiki.id}/members`)
    setMembers(r.members)
    setInvites(r.invitations)
  }, [wiki.id])
  useEffect(() => {
    load()
  }, [load])

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setMsg(null)
    try {
      await fn()
      if (ok) setMsg(ok)
      await load()
    } catch (e) {
      const code = (e as ApiError).body?.error
      setMsg(ERRORS[code] ?? '操作に失敗しました。')
    }
  }

  return (
    <div className="page settings">
      <HeaderTitle>共有設定・メンバー</HeaderTitle>
      <h1 className="page-title">共有設定</h1>
      <p className="muted">
        この wiki は<strong>非公開</strong>で、メンバーだけが読めます
        {published.length > 0 && <>（公開した {published.length} ページを除く）</>}。あなたの権限: {ROLE_LABEL[role]}
      </p>
      {msg && (
        <div className="notice settings-msg" role="status">
          {msg}
          <button className="link-btn" onClick={() => setMsg(null)}>
            閉じる
          </button>
        </div>
      )}

      <section>
        <h3>メンバー</h3>
        <table className="members">
          <tbody>
            {members.map((m) => (
              <tr key={m.userId} data-testid={`member-${m.email}`}>
                <td>
                  {m.name} <span className="muted small">{m.email}</span>
                  {m.userId === me.user.id && <span className="muted small">（あなた）</span>}
                </td>
                <td>
                  {isOwner ? (
                    <select value={m.role} onChange={(e) => run(() => api('PATCH', `/api/wikis/${wiki.id}/members/${m.userId}`, { role: e.target.value }), '権限を変更しました。')}>
                      {(['owner', 'editor', 'viewer'] as Role[]).map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </select>
                  ) : (
                    ROLE_LABEL[m.role]
                  )}
                </td>
                <td>
                  {(isOwner || m.userId === me.user.id) && (
                    <button
                      className="link-btn danger"
                      onClick={() =>
                        run(async () => {
                          await api('DELETE', `/api/wikis/${wiki.id}/members/${m.userId}`)
                          if (m.userId === me.user.id) nav('/')
                        })
                      }
                    >
                      {m.userId === me.user.id ? '退出' : '削除'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {invites.map((i) => (
              <tr key={i.email} className="invite-row">
                <td>
                  {i.email} <span className="muted small">招待中（このアカウントでログインすると参加）</span>
                </td>
                <td>{ROLE_LABEL[i.role]}</td>
                <td>
                  {isOwner && (
                    <button className="link-btn danger" onClick={() => run(() => api('DELETE', `/api/wikis/${wiki.id}/invitations/${encodeURIComponent(i.email)}`))}>
                      取り消し
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section data-testid="published-pages">
        <h3>公開中のページ</h3>
        {published.length === 0 ? (
          <p className="muted small">公開中のページはありません。オーナーはページ右上の「…」→「公開する…」で、ページを 1 つずつ公開できます。</p>
        ) : (
          <>
            <p className="muted small">次のページは、ログインしていない人も URL で読めます。公開をやめるには、ページの「公開中」を押します。</p>
            <ul className="list list-compact">
              {published.map((p) => (
                <li key={p.id}>
                  <Link to={pageUrl(wiki.slug, p.name)} className="list-row">
                    <PageName page={{ name: p.name }} />
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section data-testid="templates">
        <h3>テンプレート</h3>
        <p className="muted small">
          「<code>{TEMPLATE_PAGE}</code>」という名前のページがテンプレートになり、その階層の下に新しく作るページはこの内容から始まります。ページの「…」→「子ページのテンプレート」で、階層ごとに作れます。いちばん近い階層のものが使われます。
        </p>
        {pages.some((p) => isTemplateName(p.name)) && (
          <ul className="list list-compact">
            {pages
              .filter((p) => isTemplateName(p.name))
              .map((p) => (
                <li key={p.id}>
                  <Link to={pageUrl(wiki.slug, p.name)} className="list-row" data-testid="template-row">
                    <span>{templateScope(p.name) ? `「${templateScope(p.name)}」の下` : 'wiki 全体'}</span>
                    <span className="muted small">{p.name}</span>
                  </Link>
                </li>
              ))}
          </ul>
        )}
        {!pages.some((p) => p.name === TEMPLATE_PAGE) && (
          <Link to={pageUrl(wiki.slug, TEMPLATE_PAGE)} className="small" data-testid="root-template">
            wiki 全体のテンプレートを作る
          </Link>
        )}
      </section>

      <McpSettings wikiId={wiki.id} slug={wiki.slug} />

      {isOwner && (
        <>
          <section>
            <h3>メンバーを招待</h3>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault()
                run(() => api('POST', `/api/wikis/${wiki.id}/invitations`, { email, role: newRole }), `${email} を招待しました。`).then(() => setEmail(''))
              }}
            >
              <input type="email" required placeholder="Google アカウントのメールアドレス" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="invite-email" />
              <select value={newRole} onChange={(e) => setNewRole(e.target.value as Role)} data-testid="invite-role">
                <option value="editor">編集者</option>
                <option value="viewer">閲覧者</option>
                <option value="owner">オーナー</option>
              </select>
              <button className="btn btn-primary" type="submit">
                招待
              </button>
            </form>
            <p className="muted small">オーナー: メンバーと権限の管理 / 編集者: ページの作成・編集・削除 / 閲覧者: 閲覧とコピー</p>
          </section>
          <section>
            <h3>wiki の名前</h3>
            <form className="inline-form" onSubmit={(e) => (e.preventDefault(), run(async () => (await api('PATCH', `/api/wikis/${wiki.id}`, { name }), await reloadWiki()), '名前を変更しました。'))}>
              <input value={name} onChange={(e) => setName(e.target.value)} aria-label="wiki の名前" />
              <button className="btn" type="submit">
                変更
              </button>
            </form>
          </section>
          <section>
            <h3>トップページ</h3>
            <p className="muted small">wiki の URL（ページ名なし）を開いたときに表示するページです。未設定ならページ一覧を表示します。</p>
            <select
              value={wiki.topPageId ?? ''}
              data-testid="top-page"
              onChange={(e) => run(async () => (await api('PATCH', `/api/wikis/${wiki.id}`, { topPageId: e.target.value || null }), await reloadWiki()), 'トップページを変更しました。')}
            >
              <option value="">（なし：ページ一覧）</option>
              {pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </section>
          <section>
            <h3>AI による編集の提案</h3>
            {wiki.aiAvailable ? (
              <>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={!!wiki.aiEnabled}
                    data-testid="ai-enabled"
                    onChange={(e) => {
                      const on = e.target.checked
                      run(async () => (await api('PATCH', `/api/wikis/${wiki.id}`, { aiEnabled: on }), await reloadWiki()), on ? 'AI の提案を有効にしました。' : 'AI の提案を無効にしました。')
                    }}
                  />
                  編集者がページの「AI」から修正の提案を受けられるようにする
                </label>
                <p className="muted small">提案を作るとき、対象の文章とページの内容が Google の Gemini API に送られます。提案は差分で確認し、選んだ変更だけが保存されます。</p>
              </>
            ) : (
              <p className="muted small">サーバーに Gemini の API キー（GOOGLE_AI_API_KEY）が設定されていないため使えません。</p>
            )}
          </section>
          <section>
            <h3>URL の識別子</h3>
            <p className="muted small">
              ページの URL は <code>{location.origin}/w/{wiki.slug}/p/ページ名</code> です。変更しても、前の識別子の URL は新しい識別子へ転送されます。
            </p>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault()
                const s = normalizeSlug(slug)
                const bad = validateSlug(s)
                if (bad) return setMsg(`識別子: ${bad}`)
                run(async () => {
                  await api('PATCH', `/api/wikis/${wiki.id}`, { slug: s })
                  await reloadWiki()
                  nav(`/w/${s}/settings`, { replace: true })
                }, '識別子を変更しました。')
              }}
            >
              <span className="slug-input">
                <span className="muted">/w/</span>
                <input value={slug} onChange={(e) => setSlug(e.target.value)} data-testid="wiki-slug" aria-label="URL の識別子" />
              </span>
              <button className="btn" type="submit">
                変更
              </button>
            </form>
          </section>
          <section className="danger-zone">
            <h3>wiki の削除</h3>
            <p className="muted small">すべてのページ・履歴・画像が削除され、元に戻せません。</p>
            <button className="btn btn-danger" onClick={() => setConfirmDelete(true)}>
              この wiki を削除
            </button>
          </section>
        </>
      )}
      {confirmDelete && <DeleteWiki name={wiki.name} onClose={() => setConfirmDelete(false)} onConfirm={async () => (await api('DELETE', `/api/wikis/${wiki.id}`), nav('/'))} />}
    </div>
  )
}

function DeleteWiki({ name, onClose, onConfirm }: { name: string; onClose: () => void; onConfirm: () => void }) {
  const [typed, setTyped] = useState('')
  return (
    <Modal title="wiki を削除" onClose={onClose}>
      <p>すべてのページとメンバー設定が削除されます。確認のため wiki の名前「{name}」を入力してください。</p>
      <input className="input-block" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>
          キャンセル
        </button>
        <button className="btn btn-danger" disabled={typed !== name} onClick={onConfirm}>
          削除する
        </button>
      </div>
    </Modal>
  )
}
