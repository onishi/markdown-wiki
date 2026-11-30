/**
 * AI editing suggestions (Gemini, as in the ai-wiki project).
 *
 * The model returns the *whole revised target text*; the client diffs it against the
 * original itself, so every change — including ones the model was not asked to make —
 * is visible and can be rejected hunk by hunk.  Nothing is saved here.
 */
import { GoogleGenAI } from '@google/genai'

const MODEL = 'gemini-2.5-flash'

export const AI_PRESETS = {
  auto: 'お任せで改善: 誤字脱字、わかりにくい表現、見出しや箇条書きの構成を直す。',
  typo: '誤字脱字・表記ゆれ・文法の誤りだけを直す。表現や構成は変えない。',
  factcheck:
    '誤情報の訂正: 事実・数値・日付・固有名詞・用語の誤りや古くなった情報を Google 検索で確認し、正しい内容に直す。検索で誤りと確認できない箇所は変えない。表現や構成は変えない。summary には直した箇所を「誤 → 正」の形で挙げる（誤りがなければそう書く）。',
  clarify: '読みやすくする: 長い文を分け、順序や見出し・箇条書きを整理する。情報は減らさない。',
  trim: '簡潔にする: 重複や冗長な言い回しを削る。必要な情報は残す。',
  expand: '項目を増やす: 足りない観点を見出しや箇条として追加する。内容が本文から分からない項目は「(TBD)」とだけ書く。',
  fill: 'テンプレートを埋める: 本文はテンプレートから作った下書きです。見出し・項目・順序はそのまま保ち、ページタイトル（主題）について中身を書き込む。記入例・説明書き・空欄は内容に置き換える。分からない箇所は「(TBD)」とする。',
  tbd: '「(TBD)」「TODO」など書きかけの箇所を、本文から分かる範囲で埋める。分からない箇所はそのまま残す。それ以外は変えない。',
  table: '列挙されている情報を、適切な列を持つ Markdown の表に整理する。',
  summary: '冒頭に 2〜4 行の要約（箇条書き）を追加する。本文は変えない。',
  links:
    'リンクを張る: 【リンクにできるページ】にあるページを指している語句を wiki リンクにする。語句がページ名と同じなら [[ページ名]]、違うなら [[ページ名|語句]] と書く。各ページにつき最初の 1 か所だけ。たまたま同じ文字列でも別の意味で使われている箇所、見出し、コード、URL、既存のリンクの中はリンクにしない。語句を [[ ]] で囲むだけにし、前後に空白を足さない。リンク以外は一字一句変えない。summary にはリンクにした語句を挙げる。',
  keywords:
    '特徴語をリンクにする: 本文の特徴語（この wiki で独立したページとして説明する価値のある固有名詞・専門用語・概念）を選び、各語の最初の 1 か所を wiki リンクにする。このタスクでは、まだ存在しないページへのリンクも作ってよい。【リンクにできるページ】のページ名（または本文中の表記）が本文に出てくれば、それも特徴語としてリンクにし、[[ページ名|語句]]（同じなら [[ページ名]]）と書く。それ以外の語は本文の表記のまま [[語句]] と書き、別のページ名に向けない（その語が説明されているページであっても）。「方法」「機能」「データ」のような一般的すぎる語、文の一部を切り取った長い語句、このページの主題そのもの、見出し、コード、URL、既存のリンクの中は対象外。多くても 15 語程度、重要なものから。語句を [[ ]] で囲むだけにし、前後に空白を足さない。リンク以外は一字一句変えない。summary には選んだ語を挙げる。',
} as const
export type AiPreset = keyof typeof AI_PRESETS
export const isAiPreset = (p: unknown): p is AiPreset => typeof p === 'string' && p in AI_PRESETS
/** Tasks that only make sense with Google Search (web mode is forced on). */
export const AI_NEEDS_WEB: ReadonlySet<AiPreset> = new Set(['factcheck'])
/** Tasks about the wiki itself: no web search. */
export const AI_NO_WEB: ReadonlySet<AiPreset> = new Set(['links', 'keywords'])

/** How long the result should be compared with the target ("auto": whatever the task needs). */
export const AI_VOLUMES = {
  auto: '',
  short: '分量: 対象のおよそ半分を目安に短くする。要点は残す。',
  same: '分量: 対象とほぼ同じ長さに保つ。',
  long: '分量: 対象の 1.5〜2 倍まで（それ以上にはしない）。足してよいのは、本文にすでにある内容の説明・理由・つながり・順序だけ。一般論の解説や、本文にない手順・コマンド・バージョン・URL・例は足さない。',
} as const
export type AiVolume = keyof typeof AI_VOLUMES
export const isAiVolume = (v: unknown): v is AiVolume => typeof v === 'string' && v in AI_VOLUMES

export interface ReviseRequest {
  wikiName: string
  pageName: string
  /** The whole page (context). */
  page: string
  /** The part to rewrite (the whole page when start = 0, end = page.length). */
  start: number
  end: number
  preset: AiPreset
  /** Target length (default "auto"). */
  volume?: AiVolume
  instruction: string
  /** Let the model look things up with Google Search (grounding). */
  web?: boolean
  /** Other pages of the wiki given as background (links, backlinks, parent). */
  related?: RelatedPage[]
  /** Names of the wiki's other pages (background; existing pages may be linked). */
  wikiPages?: string[]
  /** Writing an empty page: follow this template's structure. */
  template?: { name: string; content: string }
  /** Writing an empty page: templates to choose from (or none, if none fits). */
  templates?: { name: string; content: string }[]
  /** "links" / "keywords" tasks: existing pages whose name (or last part) appears in the target. */
  linkCandidates?: LinkCandidate[]
}
export interface LinkCandidate {
  name: string
  /** The words found in the text that may refer to it (the name and/or its last part). */
  words: string[]
}
export interface RelatedPage {
  name: string
  /** How it relates to this page, in words for the prompt (e.g. "このページからのリンク先"). */
  relation: string
  content: string
}
export interface AiSource {
  uri: string
  title?: string
}
export interface ReviseResult {
  revised: string
  summary: string
  /** Web pages the answer was grounded on (web mode only). */
  sources?: AiSource[]
}
/** `onText` (optional) receives the raw answer as it streams in (the whole text so far). */
export type Reviser = (r: ReviseRequest, onText?: (soFar: string) => void) => Promise<ReviseResult>

const COMMON_RULES = `- 書き換えるのは「対象」だけです。返す revised は、書き換え後の「対象」部分の全文です（ページ全体ではありません。対象の外の文章を含めないでください）。
- 指示に関係しない箇所は一字一句変えないでください。好みで言い回しを変えないでください。
- 文体（です・ます／である）、用語、表記は元の文章に合わせてください。
- Markdown の構造を保ってください。[[ページ名]] や [[ページ名|表示名]] の wiki リンク、URL、画像、コードブロックの中身は変えないでください。
- 【wiki 内の関連ページ】があれば、その内容と矛盾しないようにしてください。関連ページに書かれている事実は、本文の事実と同じように使ってかまいません。関連ページへのリンクを足すときは、示されたページ名をそのまま使って [[ページ名]] と書いてください。`

/**
 * The answer comes in tags rather than JSON: it streams (the revised text can be shown
 * as it is written) and Google Search grounding cannot be combined with JSON output.
 */
const FORMAT = (summary: string) => `【出力形式】次の形式だけを出力してください。前後に説明やコードフェンスを付けないでください。
<summary>${summary}</summary>
<revised>
書き換え後の対象部分の全文（変更が不要なら対象をそのまま）
</revised>`

const SYSTEM = `あなたはチームで使う Markdown wiki の編集を手伝うアシスタントです。
指定された「対象」の部分を、指示に従って書き換えた結果を返します。

【ルール】
${COMMON_RULES}
- 本文（と関連ページ）に書かれていない事実・数値・固有名詞を作らないでください。推測で補わないでください。ただし対象が空で本文を新しく書くときは、確実に知っている事実だけを書き、不確かな数値・日付・固有名詞は「(TBD)」としてください。
- 本文にない URL、コマンド、設定値、関連ページ以外への [[リンク]] を新しく作らないでください。
- 変更が不要なら revised に対象をそのまま入れ、summary にその旨を書いてください。

${FORMAT('何をどう変えたか（日本語 1〜2 文）')}`

const SYSTEM_WEB = `あなたはチームで使う Markdown wiki の編集を手伝うアシスタントです。
指定された「対象」の部分を、指示に従って書き換えた結果を返します。必要に応じて Google 検索で調べてください。

【ルール】
${COMMON_RULES}
- 本文と関連ページにない事実・数値・固有名詞は、Google 検索の結果で確認できたものだけを追加してください。確認できないことは書かず、推測で補わないでください。「(TBD)」は検索で確認できた場合だけ埋めてください。
- ページタイトル（主題）について調べてください。同名の別のものと取り違えないでください。
- 本文に URL や出典は書かないでください（出典は別に表示されます）。本文にないコマンド、設定値、関連ページ以外への [[リンク]] も作らないでください。

${FORMAT('何をどう変えたか（日本語 1〜2 文。検索で確認した内容を足した場合はそのことも）')}`

/** Pull summary / revised out of the tagged web-mode answer. */
export function parseTagged(text: string): { revised: string; summary: string } {
  const a = text.indexOf('<revised>')
  const b = text.lastIndexOf('</revised>')
  if (a < 0 || b < a) throw new Error('bad_response')
  let revised = text.slice(a + '<revised>'.length, b)
  if (revised.startsWith('\n')) revised = revised.slice(1)
  if (revised.endsWith('\n')) revised = revised.slice(0, -1)
  const m = /<summary>([\s\S]*?)<\/summary>/.exec(text)
  return { revised, summary: m ? m[1].trim() : '' }
}

/** Grounding links are redirects through Google; resolve them to the real page (best effort). */
async function resolveSource(uri: string, title?: string): Promise<AiSource> {
  // Only follow Google's own redirector; never fetch arbitrary hosts from the server.
  if (!/^https:\/\/vertexaisearch\.cloud\.google\.com\//.test(uri)) return { uri, title }
  try {
    const res = await fetch(uri, { redirect: 'follow', signal: AbortSignal.timeout(5000) })
    await res.body?.cancel()
    return { uri: res.url || uri, title }
  } catch {
    return { uri, title }
  }
}

/** What the page is about: its title is the subject, and `/` in it is the hierarchy. */
export function pageInfo(wikiName: string, pageName: string): string {
  const parts = pageName.split('/').filter(Boolean)
  const leaf = parts[parts.length - 1] ?? pageName
  const lines = [`【ページ情報】`, `- wiki: ${wikiName}`, `- ページタイトル: ${pageName}`]
  if (parts.length > 1) lines.push(`- 階層: ${parts.map((p) => `「${p}」`).join(' > ')}（「${parts.slice(0, -1).join('/')}」の下にある「${leaf}」のページ）`)
  lines.push(
    `- このページの主題は「${leaf}」です。何を書くべきか・何が足りないか・どこまでが関係する内容かは、タイトル（と階層）を手がかりに判断してください。`,
    `- タイトルは画面に別に表示されるので、本文の先頭にタイトルの見出しを足す必要はありません。`,
  )
  return lines.join('\n')
}

export function buildPrompt(r: ReviseRequest): string {
  const whole = r.start === 0 && r.end === r.page.length
  const target = r.page.slice(r.start, r.end)
  const blank = target.trim() === ''
  const task = [
    blank && 'ページは空です。ページタイトル（主題）について、以下の指示に沿って本文を新しく書いてください。見出しは「##」から始め、タイトルの見出しは付けないでください。',
    AI_PRESETS[r.preset], AI_VOLUMES[r.volume ?? 'auto'], r.instruction.trim() && `追加の指示: ${r.instruction.trim()}`]
    .filter(Boolean)
    .join('\n')
  const tpl = (t: { name: string; content: string }) => `<template name="${t.name.replace(/"/g, '&quot;')}">\n${t.content.replace(/<\/template>/g, '<\\/template>')}\n</template>`
  const templates =
    blank && r.template
      ? `【テンプレート】（この wiki で決められた、このページの書き方の型）
${tpl(r.template)}
- 見出し・項目・順序はこのテンプレートのとおりにし、各項目の中身をページタイトル（主題）について書いてください。テンプレートの記入例・説明書き・空欄は内容に置き換えます。
- 書けない項目も削らず、「(TBD)」としてください。

`
      : blank && r.templates?.length
      ? `【テンプレート候補】（この wiki にあるページの書き方の型。<template> の name は、どの階層用かを示します）
${r.templates.map(tpl).join('\n')}
- ページタイトル（主題）と階層に合うものが 1 つあれば、その見出し・項目・順序に沿って書いてください（記入例・説明書き・空欄は内容に置き換え、書けない項目は「(TBD)」）。summary の先頭に「テンプレート「name」を使いました。」と書いてください。
- どれも合わなければ使わずに書き、summary にもテンプレートのことは書かないでください。

`
      : ''
  const related = r.related?.length
    ? `【wiki 内の関連ページ】（参考資料。書き換えるのは対象だけです）
${r.related.map((p) => `<related name="${p.name.replace(/"/g, '&quot;')}" relation="${p.relation}">\n${p.content.replace(/<\/related>/g, '<\\/related>')}\n</related>`).join('\n')}

`
    : ''
  const pages = r.wikiPages?.length
    ? `【wiki のページ一覧】（この wiki にあるほかのページ。新しく更新された順。参考資料です）
${r.wikiPages.map((n) => `- ${n}`).join('\n')}
- 本文を新しく書くときや項目を増やすときは、関係するページを [[ページ名]] の形でリンクしてかまいません（一覧にない名前はリンクにしない）。それ以外の指示では、リンクを足すために文章を変えないでください。

`
    : ''
  const candidates = r.linkCandidates?.length
    ? `【リンクにできるページ】（wiki に実在するページ。本文中に名前が出てくるもの）
${r.linkCandidates.map((c) => `- ${c.name}${c.words.some((w) => w !== c.name) ? `（本文中の表記: ${c.words.map((w) => `「${w}」`).join('')}）` : ''}`).join('\n')}

`
    : ''
  return `${pageInfo(r.wikiName, r.pageName)}

${templates}${related}${pages}${candidates}【指示】
${task}

${
  blank
    ? `【対象】（空のページ。書いた本文全体を revised として返してください）
<target>
</target>`
    : whole
    ? `【対象】（ページ全体）
<target>
${target}
</target>`
    : `【ページ全体】（参考。対象以外は変更しません）
<page>
${r.page}
</page>

【対象】（ページの一部）
<target>
${target}
</target>`
}`
}

export function geminiReviser(apiKey: string): Reviser {
  // systemInstruction needs v1beta (v1 rejects "Developer instruction").
  const ai = new GoogleGenAI({ apiKey, apiVersion: 'v1beta' })
  return async (r, onText) => {
    const stream = await ai.models.generateContentStream({
      model: MODEL,
      contents: buildPrompt(r),
      config: r.web ? { systemInstruction: SYSTEM_WEB, tools: [{ googleSearch: {} }] } : { systemInstruction: SYSTEM },
    })
    let text = ''
    const chunks: { uri: string; title?: string }[] = []
    for await (const res of stream) {
      let t = ''
      try {
        t = res.text ?? ''
      } catch {
        // blocked or empty chunk
      }
      if (t) {
        text += t
        onText?.(text)
      }
      for (const c of res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? []) if (c.web?.uri) chunks.push({ uri: c.web.uri, title: c.web.title })
    }
    const out = parseTagged(text)
    if (!r.web) return out
    const seen = new Set<string>()
    const unique = chunks.filter((c) => !seen.has(c.uri) && seen.add(c.uri))
    const sources = await Promise.all(unique.slice(0, 8).map((c) => resolveSource(c.uri, c.title)))
    return { ...out, sources }
  }
}

/**
 * Deterministic stand-in for automated tests (enabled only together with dev login):
 * fixes "teh" → "the" and appends a line to the target.
 */
export const fakeReviser: Reviser = async (r, onText) => {
  const target = r.page.slice(r.start, r.end)
  let revised = target.replace(/teh/g, 'the') + '\n\n（AI 追記）'
  // Templates: write along the named one, or (おまかせ) the first candidate.
  const t = r.template ?? r.templates?.[0]
  if (t && target.trim() === '') revised = t.content.trim() + '\n\n（AI 追記）'
  if (r.preset === 'links' || r.preset === 'keywords') {
    // Link the first mention of each candidate, plus one made-up link (the server must drop it).
    revised = target
    for (const c of r.linkCandidates ?? []) {
      const w = c.words[0]
      revised = revised.replace(w, w === c.name ? `[[${c.name}]]` : `[[${c.name}|${w}]]`)
    }
    revised += '\n\n[[存在しないページ]]'
    // Key terms: also a page that does not exist yet.
    if (r.preset === 'keywords') revised = revised.replace('特徴語', '[[特徴語]]')
  }
  const summary = `${t && target.trim() === '' ? `テンプレート「${t.name}」を使いました。` : ''}テスト用の提案（${r.preset}${r.volume && r.volume !== 'auto' ? ', ' + r.volume : ''}${r.web ? ', web' : ''}）`
  if (onText) {
    // Stream it like the model does: partway, a pause, then the rest.
    const whole = `<summary>${summary}</summary>\n<revised>\n${revised}\n</revised>`
    const cut = whole.indexOf('<revised>') + '<revised>\n'.length + Math.ceil(revised.length / 2)
    onText(whole.slice(0, cut))
    await new Promise((res) => setTimeout(res, r.instruction.includes('[slow]') ? 1500 : 50))
    onText(whole)
  }
  return { revised, summary, sources: r.web ? [{ uri: 'https://example.com/source', title: 'example.com' }] : undefined }
}

/** The paragraphs of `content` that mention `term` (with the heading above each), joined with 「…」. */
export function excerptAround(content: string, term: string, max = 2000): string {
  const blocks = content.split(/\n[ \t]*\n/)
  const out: string[] = []
  let heading = ''
  let lastHeading = ''
  let used = 0
  for (const b of blocks) {
    if (/^#{1,6}\s/.test(b.trim())) heading = b.trim().split('\n')[0]
    if (!b.includes(term)) continue
    const piece = (heading && heading !== lastHeading && !b.trim().startsWith(heading) ? heading + '\n\n' : '') + b.trim()
    lastHeading = heading
    if (used + piece.length > max) {
      if (!out.length) out.push(piece.slice(0, max) + '…')
      break
    }
    out.push(piece)
    used += piece.length
  }
  return out.join('\n\n…\n\n')
}
