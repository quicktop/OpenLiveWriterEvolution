import {resolve} from 'node:path'
import {config, launch, report, run, splitImages, title, wait, wordpress} from './harness.mjs'

const [exe, shots] = process.argv.slice(2)
if (!exe) throw Error('Usage: node tests/live-wordpress/run.mjs <WriterRust.exe> [screenshot folder]')
const site = config(), wp = wordpress(site), {rows, check} = report()
const app = await launch(resolve(exe), shots && resolve(shots))
const base = {site: site.site, user: site.user, route: 'wp', host: '', port: 21, folder: '', public: '', login: '', secret: '', fingerprint: '', verify: false}
const settings = {...base, password: ''}
let accountId

const save = (name, html, draft) => app.invoke('save', {draft: {...(draft || {id: '', revision: 0, updated: 0}), title: name, html}})
const job = (draft, extra) => ({id: draft.id, revision: draft.revision, live: false, settings, accountId, parts: splitImages(draft.html), options: {}, seo: {}, kind: 'post', preserveDate: false, featuredSource: null, featuredImage: null, ...extra})
const publish = (draft, extra) => app.attempt('publish', {job: job(draft, extra)})
const match = (draft, postId) => app.attempt('match_pending', {settings, accountId, id: draft.id, postId})
const read = id => wp.get(`posts/${id}?context=edit`)
const uploaded = async token => (await wp.get('media?context=edit&per_page=3&search=' + token))[0]

async function connection() {
  let r = await app.attempt('test_connection', {settings: {...base, password: 'wrong wrong'}, accountId: null})
  check('錯誤密碼被拒絕', r.err === 'auth', r)
  accountId = (await app.invoke('account_save', {account: {id: '', name: '測試站', settings: {...base, password: site.password}, remember: true}})).id
  await app.ev(`localStorage.writerAccount=${JSON.stringify(accountId)}`)
  r = await app.attempt('test_connection', {settings, accountId})
  check('以記住的帳號連線', r.ok, r)
  if (process.env.WRITER_LIVE_BLOCKED) {
    r = await app.attempt('test_connection', {settings: {...base, site: process.env.WRITER_LIVE_BLOCKED, password: site.password}, accountId: null})
    check('主機阻擋（403）不會誤報為密碼錯誤', r.err === 'blocked', r)
  }
}

async function article() {
  const images = [await app.picture('png'), await app.picture('jpeg', 1200, 800, 'image/jpeg'), await app.picture('webp', 640, 480, 'image/webp'), await app.picture('big', 3200, 2000, 'image/jpeg')]
  const html = `<p>第一段，<strong>粗體</strong>與<a href="https://example.com/?a=1&amp;b=2">連結</a>。😀</p>\n<h2>標題二</h2>\n${images.map((src, i) => `<p><img src="${src}" alt="圖${i + 1}"></p>`).join('\n')}\n<table><tbody><tr><th>欄位</th><td>值 C:\\path\\new</td></tr></tbody></table>\n<pre><code>if (a &lt; b &amp;&amp; c) { return "\\n"; }</code></pre>`
  let draft = await save(title('多圖'), html)
  const before = await wp.media()
  let r = await publish(draft)
  check('多圖草稿上傳', r.ok?.status === 'draft' && r.ok.images === 4, r)
  const id = r.ok.post
  let post = await read(id)
  check('媒體庫剛好新增 4 張', await wp.media() === before + 4)
  const urls = [...post.content.raw.matchAll(/<img src="([^"]+)"/g)].map(m => m[1])
  check('內容逐字相同（僅圖片網址替換）', post.content.raw === splitImages(html).map((part, i) => i % 2 ? urls[i >> 1] : part).join(''))
  const states = await Promise.all(urls.map(async url => (await fetch(url)).status))
  check('圖片公開網址可讀', states.every(s => s === 200), states)

  const options = {categories: ['分類' + run], tags: ['標籤' + run, 'Tag-' + run], slug: 'writer-live-' + run, excerpt: '摘要「測試」', visibility: 'public'}
  draft = await save(draft.title, draft.html + '\n<p>第二版</p>', draft)
  r = await app.attempt('publish_estimate', {job: job(draft, {live: true, options, featuredImage: 1})})
  check('發布前估算', r.ok?.status === 'publish', r)
  r = await publish(draft, {live: true, options, featuredImage: 1, expectedStatus: 'publish'})
  post = await read(id)
  check('公開發布，含分類、標籤、代稱、摘要、精選圖片', r.ok?.status === 'publish' && post.slug === options.slug && post.excerpt.raw === options.excerpt && post.categories.length === 1 && post.tags.length === 2 && post.featured_media > 0, r)
  check('更新時沒有重複上傳圖片', await wp.media() === before + 4)
  const page = await fetch(post.link)
  check('公開頁面可瀏覽且含新內容', page.status === 200 && (await page.text()).includes('第二版'))
  return {draft, id, slug: options.slug}
}

/** The page keeps its own draft; open ours through the article center as a user would. */
async function open(name) {
  await app.click("document.querySelector('.center-button')")
  await wait(1500) // The saved account is selected once it has loaded.
  await app.click(`[...document.querySelectorAll('button,[role=tab]')].find(b=>b.offsetParent&&b.textContent.trim().startsWith('本機'))`)
  await app.click(`[...document.querySelectorAll('.ac-list li button')].find(b=>b.innerText.includes(${JSON.stringify(name)}))`)
  await app.click("document.querySelector('.ac-actions button:nth-child(2):enabled')")
  await app.until(`document.querySelector('.title')?.value.includes(${JSON.stringify(name)})`)
  await wait(500)
}
async function publishDialog() {
  await app.click("document.querySelector('[data-ribbon=publish]:enabled')||" + app.button('發佈'))
  await app.until("!!document.querySelector('.publish-dialog form')")
  await wait(1000)
  await app.fill('.publish-dialog .account select', accountId)
  await wait(400)
}
async function confirmPublish() {
  const primary = "document.querySelector('.publish-dialog button.primary:enabled')"
  await app.click(primary)
  await app.click("document.querySelector('.publish-dialog .publish-review .confirm input:enabled')", 30)
  await wait(200)
  await app.click(primary)
  await app.click(app.button('繼續', '.publish-preflight'))
}

async function conflict({draft, id}) {
  await wait(1100) // WordPress stores whole seconds.
  await wp.post('posts/' + id, {content: (await read(id)).content.raw + '\n<p>網站後台新增的段落</p>'})
  draft = await save(draft.title, draft.html + '\n<p>本機新增的段落</p>', draft)
  const media = await wp.media()
  const r = await publish(draft, {live: true})
  check('網站已改過時阻止覆寫', r.err === 'conflict', r)
  await open('多圖 ' + run)
  await publishDialog()
  await app.click(app.button('比對並合併'))
  await app.click(app.button('讀取網站版本', '.merge-dialog'))
  await app.click(app.button('全部兩者都保留', '.merge-dialog'), 30)
  await app.shot('merge')
  await app.click(`[...document.querySelectorAll('.merge-dialog button')].find(b=>!b.disabled&&b.textContent.startsWith('套用段落選擇'))`)
  await app.click(app.button('儲存合併後的草稿', '.merge-dialog'))
  await app.until("!document.querySelector('.merge-dialog')")
  draft = await app.invoke('load_draft', {id: draft.id})
  const done = await publish(draft, {live: true}), text = (await read(id)).content.raw
  check('以合併視窗合併後發布，兩邊段落都保留', done.ok && ['網站後台新增', '本機新增'].every(s => text.split(s).length === 2), done)
  check('合併後未重複上傳圖片', await wp.media() === media)
}

async function statuses() {
  const date = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 19)
  let r = await publish(await save(title('排程'), '<p>排程文章</p>'), {live: true, options: {date}})
  const post = await read(r.ok?.post)
  check('排程發布（UTC 日期正確）', post.status === 'future' && post.date_gmt === date, post.date_gmt)
  r = await publish(await save(title('私密'), '<p>私密</p>'), {live: true, options: {visibility: 'private'}})
  check('私密發布', r.ok?.status === 'private', r)
}

async function lostReplies({id, slug}) {
  let draft = await save(title('fault-after-' + run), '<p>回應遺失</p>'), r = await publish(draft)
  check('回應遺失 → 待確認', r.err === 'pending', r)
  r = await publish(draft)
  let list = await wp.find('fault-after-' + run)
  check('再按發布會拒絕重送，網站只有 1 篇', r.err === 'pending' && list.length === 1, r)
  r = await match(draft, id)
  check('核對到別篇文章 → 不接受', r.ok?.linked !== true, r)
  r = await match(draft, list[0].id)
  check('核對正確文章 → 接回', r.ok?.linked === true, r)
  draft = await save(title('relinked'), '<p>接回後更新</p>', draft)
  r = await publish(draft)
  list = await wp.find('relinked ' + run)
  check('接回後可更新，仍只有 1 篇', r.ok && list.length === 1 && list[0].content.raw.includes('接回後'), r)
  r = await publish(await save(title('fault-before-' + run), '<p>未寫入</p>'))
  check('寫入前中斷 → 待確認，網站無文章', r.err === 'pending' && !(await wp.find('fault-before-' + run)).length, r)
  draft = await save(title('fault-after-s' + run), '<p>代稱重複</p>')
  await publish(draft, {live: true, options: {slug, excerpt: 'x'}})
  list = await wp.find('fault-after-s' + run)
  r = await match(draft, list[0]?.id)
  check('代稱被加 -2 的遺失回應仍可接回', r.ok?.linked === true && list[0].slug === slug + '-2', r)
}

async function lostPictures() {
  for (const [key, label, width, height, mime] of [['m', '一般圖片', 800, 450, 'image/png'], ['b', '3000px 大圖', 3000, 1800, 'image/jpeg']]) {
    const source = await app.picture('lost' + key, width, height, mime), token = `fault-after-${key}${run}`
    const before = await wp.media()
    let draft = await save(title(token), `<p>圖片回應遺失</p><p><img src="${source}"></p>`), r = await publish(draft)
    const again = await publish(draft)
    check(label + '回應遺失 → 未確認，重試不再上傳', r.err === 'uncertain' && again.err === 'uncertain' && await wp.media() === before + 1, {r, again})
    const item = await uploaded(token)
    if (key === 'b') check('大圖在媒體庫顯示為 -scaled', item.source_url.includes('-scaled.'), item.source_url)
    // Through the real dialog, with the address the media library shows.
    await open(token)
    await app.click("document.querySelector('[data-ribbon=stages]:enabled')||" + app.button('預先上傳圖片'))
    await app.click(app.button('開始上傳', '.staging-panel'))
    await app.until("!!document.querySelector('.staging-recovery input:enabled')", 30)
    await app.fill('.staging-recovery input', item.source_url)
    await app.click(app.button('驗證並接回', '.staging-recovery'))
    await app.until("!document.querySelector('.staging-recovery input:disabled')&&document.querySelectorAll('.staging-panel .staging-log[aria-label] > li').length>1", 30)
    const log = await app.ev("document.querySelector('.staging-panel .staging-log[aria-label] > li:last-child').innerText")
    await app.shot('recover-' + key)
    check(label + '以媒體庫網址接回', log.includes('已驗證並接回'), log)
    await app.click(app.button('關閉', '.staging-panel'))
    draft = await save(title('recovered-' + key), draft.html, draft)
    r = await publish(draft, {featuredImage: 0})
    const post = r.ok && await read(r.ok.post)
    check(label + '接回後可設為精選圖片，且未再上傳', post?.featured_media === item.id && post.content.raw.includes(item.source_url) && await wp.media() === before + 1, r)
  }
}

const BLOCKS = `<!-- wp:heading {"level":3,"className":"is-style-default"} -->\n<h3 class="wp-block-heading is-style-default">區塊標題</h3>\n<!-- /wp:heading -->\n\n<!-- wp:paragraph {"align":"center"} -->\n<p class="has-text-align-center">置中段落</p>\n<!-- /wp:paragraph -->\n\n<!-- wp:columns -->\n<div class="wp-block-columns"><!-- wp:column -->\n<div class="wp-block-column"><!-- wp:paragraph -->\n<p>左欄</p>\n<!-- /wp:paragraph --></div>\n<!-- /wp:column --></div>\n<!-- /wp:columns -->\n\n<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li>項目</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list -->`

async function gutenberg() {
  const remote = await wp.post('posts', {title: title('Gutenberg'), status: 'draft', content: BLOCKS})
  const {ok: draft, err} = await app.attempt('import_post', {accountId, postId: remote.id})
  check('匯入 Gutenberg 文章，內容逐字相同', draft?.html === BLOCKS, err)
  await open('Gutenberg ' + run)
  await app.ev(`(()=>{const p=[...document.querySelectorAll('.tiptap p')].find(x=>x.textContent==='置中段落');document.querySelector('.tiptap').focus();const s=getSelection();s.selectAllChildren(p);s.collapseToEnd()})()`)
  await wait(200)
  await app.type('，Writer 補字')
  await wait(500)
  await app.click("document.querySelector('header .primary')")
  let saved
  const stored = async text => { for (let i = 0; i < 50 && !saved?.html.includes(text); i++) { await wait(200); saved = await app.invoke('load_draft', {id: draft.id}) } }
  await stored('補字')
  const edited = BLOCKS.replace('置中段落', '置中段落，Writer 補字')
  check('編輯器改一個字，其他區塊標記不變', saved.html === edited)
  // Enter, Ctrl+Shift+8, as a user would
  const key = (name, extra = '') => app.ev(`document.querySelector('.tiptap').dispatchEvent(new KeyboardEvent('keydown',{key:'${name}',bubbles:true,cancelable:true${extra}}))`)
  await key('Enter')
  await key('8', ",code:'Digit8',keyCode:56,ctrlKey:true,shiftKey:true")
  await app.type('Writer 新清單')
  await wait(500)
  await app.click("document.querySelector('header .primary')")
  await stored('新清單')
  const list = saved.html.match(/<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li[^>]*>.*?Writer 新清單.*?<\/li>\n<!-- \/wp:list-item --><\/ul>\n<!-- \/wp:list -->/)?.[0]
  check('新增的清單是 WordPress 清單區塊，其他區塊不變', !!list && saved.html.replace(new RegExp('\\s*' + list.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '').replace(/\s/g, '') === edited.replace(/\s/g, ''), saved.html)
  await publishDialog()
  await confirmPublish()
  await app.until("!!document.querySelector('.publish-dialog .success')", 30)
  await app.shot('published')
  check('從發布視窗更新成功', (await read(remote.id)).content.raw === saved.html)
  check('網站以清單區塊顯示', /<ul class="wp-block-list">\s*<li[^>]*>.*?Writer 新清單/.test((await read(remote.id)).content.rendered))
  await app.click(app.button('關閉', '.publish-dialog') + "||document.querySelector('.publish-dialog button[aria-label=關閉]')||document.querySelector('dialog button[aria-label]')")
}

/** The client gives up after 60 seconds, so this runs beside everything else. */
async function timeout() {
  const draft = await save(title('fault-slow-' + run), '<p>逾時</p>'), started = Date.now(), r = await publish(draft)
  const list = await wp.find('fault-slow-' + run), linked = await match(draft, list[0]?.id)
  check('連線逾時 → 待確認並可接回', r.err === 'pending' && list.length === 1 && linked.ok?.linked, {seconds: Math.round((Date.now() - started) / 1000), r})
}

const stop = e => check('測試中斷', false, String(e.stack))
try {
  await connection()
  const only = process.env.WRITER_LIVE_ONLY?.split(',')
  const step = (name, task) => !only || only.includes(name) ? task() : undefined
  const slow = step('timeout', () => timeout().catch(stop))
  try {
    const main = await article()
    await step('statuses', statuses)
    await step('lost', () => lostReplies(main))
    await step('gutenberg', gutenberg)
    await step('merge', () => conflict(main))
    await step('pictures', lostPictures)
  } catch (e) { await app.shot('stopped').catch(() => {}); stop(e) }
  await slow
} catch (e) { stop(e) } finally {
  for (const [name, task] of [['清理測試站', async () => { const n = await wp.clean(); console.log(`Removed ${n} items`) }], ['清理本機', app.close]]) await task().catch(e => check(name, false, e.message))
}
const passed = rows.filter(row => row.ok).length
console.log(`\n${passed}/${rows.length} run ${run}`)
process.exit(passed === rows.length ? 0 : 1)
