import { describe, expect, it } from 'vitest'
import { DocumentSession } from '../../../src/core/documents/DocumentSession'
import { applyHtmlSourceEdit } from '../../../src/shared/html/htmlSourceEdits'
import { flattenHtmlSourceNodes, inspectHtmlSource } from '../../../src/shared/html/htmlSourceStructure'
import { createCoeditSession, mergeCoeditHtml } from '../../../src/shared/html/v2/coeditThreeWayMerge'
import type { DocumentSnapshot } from '../../../src/shared/workbench/document'

const replay = /domTextOverrides|cw-html-authoring-records|data-cw-author-key|data-gl-/i
const title = '山谷小影展'
const manualTitle = '草坡 & 星空 <首场>'
const escapedTitle = '草坡 &amp; 星空 &lt;首场&gt;'
const movement = '120px 64px'
const card = '<article id="film" style="translate: 0px 0px;"><h2 class="name">山谷小影展</h2></article>'
const base = `<main class="list"><h1>今晚</h1>${card}</main>`
const ai = `<main class="schedule">
  <h1>周末放映安排</h1>
  <div class="grid-shell">
    <section class="panel">
      <aside>新增场地提示</aside>
      <article id="film" style="translate: 0px 0px;">
        <h2 class="name">山谷小影展</h2>
      </article>
    </section>
  </div>
</main>`
const moved = (source: string) => source.replace('0px 0px', movement).replace(title, escapedTitle)

// The same two source commands an editor sends, including sequential UTF-16 ranges.
function draft() {
  const nodes = flattenHtmlSourceNodes(inspectHtmlSource(base).roots)
  const result = applyHtmlSourceEdit(base, { type: 'batch', commands: [
    { type: 'style', target: nodes.find(n => n.attributes.id === 'film')!.address!, patch: { translate: movement } },
    { type: 'text', target: nodes.find(n => n.value === title)!.address!, text: manualTitle },
  ] })
  if (!result.ok) throw new Error(result.message)
  return { base, human: result.source, humanChanges: result.changes, ai }
}

function check(snapshot: DocumentSnapshot, source: string, revision: number, undoDepth: number, redoDepth: number) {
  expect(snapshot).toMatchObject({ model: { kind: 'text', source }, revision, dirty: source !== base,
    undoDepth, redoDepth, recoverable: true })
  expect(source).not.toMatch(replay)
}

async function navigate(session: DocumentSession, type: 'undo' | 'redo') {
  const { documentId, epoch, revision } = session.readIdentity()
  const receipt = await session.execute({ documentId, epoch, actor: 'human', operationId: `${type}-${revision}`,
    baseRevision: revision, mutation: { type } })
  expect(receipt).toMatchObject({ status: 'applied', beforeRevision: revision, revision: revision + 1 })
}

describe('Stage 0A-3 · 三方结构合并与独立撤销', () => {
  it('保留未存位移和文字、AI 重排与新增兄弟，原生单步 Undo / Redo 精确往返', async () => {
    const input = draft()
    expect(input.human).toBe(moved(base))
    const { session, report, readCheckpoint } = await createCoeditSession(input)
    expect(session).toBeInstanceOf(DocumentSession)
    expect(report).toMatchObject({ status: 'merged', html: moved(ai), conflicts: [], unplaced: [] })
    expect(report.appliedHumanEdits).toMatchObject([
      { field: 'style.translate', base: '0px 0px', local: movement },
      { field: 'text', base: title, local: manualTitle },
    ])
    const page = new DOMParser().parseFromString(report.html, 'text/html')
    const film = page.querySelector<HTMLElement>('main.schedule > .grid-shell > .panel > aside + #film')!
    expect(film.getAttribute('style')).toContain('translate: 120px 64px')
    expect(film.querySelector('h2')?.textContent).toBe(manualTitle)
    expect(page.querySelector('h1')?.textContent).toBe('周末放映安排')
    expect(session.readRevision(0)?.model).toMatchObject({ source: base })
    expect(session.readRevision(1)).toMatchObject({ dirty: true, model: { source: input.human } })
    expect(readCheckpoint().past.map(entry => entry.actor)).toEqual(['human', 'agent'])
    check(session.read(), moved(ai), 2, 2, 0)
    await navigate(session, 'undo')
    check(session.read(), input.human, 3, 1, 1)
    await navigate(session, 'redo')
    check(session.read(), moved(ai), 4, 2, 0)
    expect(session.readSavedSource()).toBe(base)
  })

describe('placing a newly authored inline style among existing attributes', () => {
  it.each([
    ['<p id="item">甲</p>', '<p style="color:blue" id="item">甲</p>'],
    ['<p class="line" id="item">甲</p>', '<p class="line" style="color:blue" id="item">甲</p>'],
    ['<p id="item">甲</p>', '<p id="item" style="color:blue">甲</p>'],
  ])('preserves the actual source position while accepting independent AI text for %s', (base, human) => {
    const ai = base.replace('甲', '返回稿')
    expect(mergeCoeditHtml({ base, human, ai })).toMatchObject({
      status: 'merged', html: human.replace('甲', '返回稿'), conflicts: [], unplaced: [],
      appliedHumanEdits: [{ field: 'style.color', base: null, local: 'blue' }],
    })
  })

  it('preserves independently changed remote attributes and still detects edits to the same CSS property', () => {
    const base = '<p id="item">甲</p>', human = '<p style="color:blue" id="item">甲</p>'
    const ai = '<p class="fresh" id="item">返回稿</p>'
    expect(mergeCoeditHtml({ base, human, ai })).toMatchObject({
      status: 'merged', html: '<p class="fresh" id="item" style="color:blue">返回稿</p>',
    })
    const conflicting = '<p id="item" style="color:red">返回稿</p>'
    expect(mergeCoeditHtml({ base, human, ai: conflicting })).toMatchObject({
      status: 'conflict', conflicts: [{ field: 'style.color', local: 'blue', remote: 'red' }], html: conflicting, retainedHuman: human,
    })
    const withOtherChange = human.replace('id=', 'lang="zh" id=')
    expect(mergeCoeditHtml({ base, human: withOtherChange, ai })).toMatchObject({
      status: 'unplaced', html: ai, retainedHuman: withOtherChange,
    })
  })
})

  it('只撤销 AI 后仍是未存的完整人稿，再撤销才回到干净基稿', async () => {
    const { session, undoActor } = await createCoeditSession(draft())
    await undoActor('agent')
    check(session.read(), moved(base), 3, 1, 1)
    await navigate(session, 'undo')
    check(session.read(), base, 4, 0, 2)
  })

  it('只撤销人类，保留 AI 对同卡其他 CSS 的修改，撤销本次操作可回合并态', async () => {
    const styled = ai.replace('translate: 0px 0px;', '--icon: url(data:image/png;base64,ABC); translate: 0px 0px; border-radius: 18px;')
    const { session, report, undoActor } = await createCoeditSession({ ...draft(), ai: styled })
    expect(report.status).toBe('merged')
    expect(report.html).toContain('--icon: url(data:image/png;base64,ABC);')
    expect(report.html).toContain('border-radius: 18px;')
    expect(report.html).toContain('translate: 120px 64px;')
    expect(report.html).toContain(escapedTitle)
    check(session.read(), report.html, 2, 2, 0)
    await undoActor('human')
    check(session.read(), styled, 3, 3, 0)
    await navigate(session, 'undo')
    check(session.read(), report.html, 4, 2, 1)
    await navigate(session, 'redo')
    check(session.read(), styled, 5, 3, 0)
  })

  it('AI 分支无改动时直接撤销人稿历史，重做仍回到未存稿', async () => {
    const { session, undoActor } = await createCoeditSession({ ...draft(), ai: base })
    await expect(undoActor('human')).resolves.toMatchObject({ status: 'applied' })
    check(session.read(), base, 2, 0, 1)
    await navigate(session, 'redo')
    check(session.read(), moved(base), 3, 1, 0)
  })

  it('独立 AI 分支先重排基稿，撤销人稿准确保留该分支', async () => {
    const independent = `<section>${base}</section>`
    const { session, report, undoActor } = await createCoeditSession({ ...draft(), ai: independent })
    expect(report.html).toBe(moved(independent))
    await expect(undoActor('human')).resolves.toMatchObject({ status: 'applied' })
    check(session.read(), independent, 3, 3, 0)
  })

  it.each([
    ['AI 与人稿相同', moved(base), 'conflict'],
    ['AI 以未存人稿为基线只重排父层', `<section>${moved(base)}</section>`, 'conflict'],
    ['AI 已携带人稿文字，仍需合入位移', ai.replace(title, escapedTitle), 'merged'],
    ['AI 已携带人稿位移，仍需合入文字', ai.replace('0px 0px', movement), 'conflict'],
  ])('%s 时拒绝混同的定向撤销，内容和历史不变', async (_, proposal, status) => {
    const { session, report, undoActor } = await createCoeditSession({ ...draft(), ai: proposal })
    expect(report.status).toBe(status)
    const snapshot = session.read()
    await expect(undoActor('human')).rejects.toThrow('无法独立撤销')
    expect(session.read()).toEqual(snapshot)
  })

  it('离线实稿摘录 · 无行列提示，按唯一 class 和基线原文接回新增 id 的时间栏', async () => {
    // 《山谷小影展》output/ai-native-ultra/luna-fast-three-1221/internal/r2/versions/{001,002}.html L11.
    // Only the source fragment is under test. The full page also updates venueTimes at runtime.
    const original = '<div class="open-time">开场 19:30:00　·　收场最晚 19:42:00</div>'
    const proposal = '<div><div class="venue-tools"><div class="venue-switch" role="group" aria-label="选择放映场地"><button type="button" data-venue="grass" aria-pressed="true">☀ 草坡</button><button type="button" data-venue="shelter" aria-pressed="false">☂ 雨棚</button></div><div class="open-time" id="venueTimes">开场 19:30:00　·　收场最晚 19:42:00</div></div><div class="venue-note" id="venueRule">换盘 00:15 · 草坡场条件</div></div>'
    const human = '<div class="open-time" style="translate: 120px 64px;">提前十分钟入场</div>'
    const { report, session, undoActor } = await createCoeditSession({ base: original, human, ai: proposal })
    expect(report.status).toBe('merged')
    expect(report.html).toBe(proposal.replace('id="venueTimes">开场 19:30:00　·　收场最晚 19:42:00',
      'id="venueTimes" style="translate: 120px 64px;">提前十分钟入场'))
    expect(report.html).not.toMatch(replay)
    await undoActor('agent')
    expect(session.read().model).toMatchObject({ source: human })
  })

  it('同一标题改成不同文字时保留三方值，不提交半份合并', async () => {
    const input = { ...draft(), ai: ai.replace(title, '雨棚放映会') }
    const { session, report } = await createCoeditSession(input)
    expect(report).toMatchObject({ status: 'conflict', appliedHumanEdits: [], retainedHuman: input.human,
      conflicts: [{ field: 'text', base: title, local: manualTitle, remote: '雨棚放映会' }] })
    check(session.read(), input.human, 1, 1, 0)
  })

  it('同一业务属性跨父层重排仍可定位，同一 CSS 属性异改明确冲突', () => {
    const original = '<p data-item="river" style="translate: 0px 0px;">山谷小影展</p>'
    const proposal = `<section><p data-item="lake">山谷小影展</p>${original}</section>`
    const input = { base: original, human: moved(original), ai: proposal }
    expect(mergeCoeditHtml(input).html).toBe(proposal.replace(original, moved(original)))
    const conflict = mergeCoeditHtml({ ...input, ai: proposal.replace('0px 0px', '4px 5px') })
    expect(conflict).toMatchObject({ status: 'conflict',
      conflicts: [{ field: 'style.translate', base: '0px 0px', local: movement, remote: '4px 5px' }] })
  })

  it.each([
    ['<header>@</header>', '<footer>@</footer>'],
    ['<main id="page"><header><div>@</div></header></main>', '<main id="page"><footer><div>@</div></footer></main>'],
    ['<section role="banner">@</section>', '<section role="contentinfo">@</section>'],
    ['<section aria-labelledby="a">@</section>', '<section aria-labelledby="b">@</section>'],
    ['<section id="s" aria-labelledby="a">@</section>', '<section id="s" aria-labelledby="b">@</section>'],
  ])('唯一 class 和原文不能从 %s 串到 %s', (left, right) => {
    const label = '<span class="label" style="translate: 0px 0px;">山谷小影展</span>'
    const original = left.replace('@', label), proposal = right.replace('@', label)
    expect(mergeCoeditHtml({ base: original, human: moved(original), ai: proposal })).toMatchObject({
      status: 'unplaced', html: proposal, retainedHuman: moved(original), appliedHumanEdits: [],
      unplaced: [{ field: 'style' }, { field: 'text' }],
    })
  })

  it('同一语义父层可以接回，目标自身的唯一 id 可以跨语义父层', () => {
    for (const id of ['', ' id="schedule"']) {
      const label = `<span class="label"${id}>山谷小影展</span>`
      const original = `<header>${label}</header>`
      const proposal = id ? `<footer>${label}</footer>` : `<header><b>新</b>${label}</header>`
      expect(mergeCoeditHtml({ base: original, human: moved(original), ai: proposal }))
        .toMatchObject({ status: 'merged', html: moved(proposal) })
    }
  })

  it.each(['gl-key', 'cw-author-key', 'color', 'style', 'theme', 'size', 'width', 'height', 'x', 'y', 'top', 'left',
    'right', 'opacity', 'unknown-id'])(
    'data-%s 私有或表现属性不能充当唯一业务主键', key => {
      const original = `<p data-${key}="one">山谷小影展</p>`
      const proposal = `<section>${original}</section>`
      expect(mergeCoeditHtml({ base: original, human: moved(original), ai: proposal })).toMatchObject({
        status: 'unplaced', html: proposal, appliedHumanEdits: [], unplaced: [{ field: 'text' }],
      })
    })

  it.each(['<p data-item="river">山谷小影展</p>', '<article data-item="river"><h2>山谷小影展</h2></article>'])(
    '自身或近祖先业务键不能越过外层不同 id 绑定 %s', item => {
      const original = `<main id="first"><section>${item}</section></main>`
      const proposal = original.replace('first', 'second')
      expect(mergeCoeditHtml({ base: original, human: moved(original), ai: proposal })).toMatchObject({
        status: 'unplaced', html: proposal, appliedHumanEdits: [], unplaced: [{ field: 'text' }],
      })
    })

  it.each([
    ['<pre id="copy">@</pre>', '  X', ' X'],
    ['<pre id="copy">@</pre>', 'X', '\nX'],
    ['<textarea id="copy">@</textarea>', 'X', '\n'],
    ['<textarea id="copy">@</textarea>', 'X', 'X '],
    ['<code id="copy">@</code>', 'X', '\n  X\n'],
    ['<pre><span id="copy">@</span></pre>', 'X', '\n  X\n'],
    ['<pre id="copy">@</pre>', '  ', '   '],
    ['<p id="copy">@</p>', 'X', ' X'],
    ['<p id="copy">@</p>', 'X', 'X\u00a0'],
    ['<p id="copy">@</p>', 'X', 'Y '],
  ])('%s 原文 %j 与远端 %j 的显著空白冲突保留三方值', (template, original, remote) => {
    const source = (value: string) => template.replace('@', value)
    expect(mergeCoeditHtml({ base: source(original), human: source('Y'), ai: source(remote) })).toMatchObject({
      status: 'conflict', html: source(remote), retainedHuman: source('Y'), appliedHumanEdits: [],
      conflicts: [{ field: 'text', base: original, local: 'Y', remote }],
    })
  })

  it.each([
    ['margin', 'margin-left'], ['margin-right', 'margin'], ['padding', 'padding-top'],
    ['border-left-color', 'border'], ['background', 'background-color'], ['font-size', 'font'],
    ['flex', 'flex-basis'], ['inset', 'right'], ['top', 'inset'], ['gap', 'column-gap'],
    ['row-gap', 'gap'], ['overflow', 'overflow-x'], ['overflow-y', 'overflow'],
    ['outline-width', 'outline'], ['translate', 'transform'], ['transform', 'translate'],
    ['margin-top', 'margin-bottom'],
    ['transition', 'transition-duration'], ['animation-delay', 'animation'], ['grid-column', 'grid-column-end'],
    ['grid-area', 'grid-row-start'], ['place-items', 'align-items'], ['place-content', 'justify-content'],
    ['columns', 'column-width'], ['rotate', 'scale'], ['foo', 'foo-bar'],
  ])('两侧同时新增同族 CSS %s 和 %s 必须冲突', (local, remote) => {
    const styled = (css: string) => `<p id="copy" style="color: red;${css}">X</p>`
    const human = styled(`${local}: inherit;`), proposal = styled(`${remote}: initial;`)
    expect(mergeCoeditHtml({ base: styled(''), human, ai: proposal })).toMatchObject({
      status: 'conflict', html: proposal, retainedHuman: human, appliedHumanEdits: [],
      conflicts: [{ field: `style.${local}`, base: null, local: 'inherit', remoteField: `style.${remote}`, remote: 'initial' }],
    })
  })

  it('AI 删除简写也与手改长属性冲突，未改的简写不误报', () => {
    const original = '<p id="copy" style="margin: 1px; color: red;">X</p>'
    const human = original.replace('color:', 'margin-left: 3px; color:')
    const proposal = original.replace('margin: 1px; ', '')
    expect(mergeCoeditHtml({ base: original, human, ai: proposal })).toMatchObject({
      status: 'conflict', html: proposal, conflicts: [{ field: 'style.margin-left', remote: null }],
    })
    const independent = mergeCoeditHtml({ base: original, human, ai: original.replace('red', 'blue') })
    expect(independent.status).toBe('merged')
    expect(independent.html).toContain('margin-left: 3px;')
    expect(independent.html).toContain('color: blue;')
  })

  it.each([
    ['margin: 1px;', 'margin-left: 2px;', 'margin-left: 3px;'],
    ['transition: opacity 1s;', 'transition-duration: 5s;', 'transition-duration: 2s;'],
  ])('%s 和长属性调序改变级联，另一侧改值时两个方向都报冲突', (short, long, update) => {
    const original = `<p id="copy" style="${short} ${long}">X</p>`
    const reversed = original.replace(`${short} ${long}`, `${long} ${short}`)
    const edited = original.replace(long, update)
    for (const [human, proposal] of [[edited, reversed], [reversed, edited]]) {
      expect(mergeCoeditHtml({ base: original, human, ai: proposal })).toMatchObject({
        status: 'conflict', html: proposal, retainedHuman: human, appliedHumanEdits: [],
      })
    }
  })

  it('人稿将 color 移到 all 前，AI 改色时报告两条声明的冲突并保留人稿', () => {
    const original = '<p id="copy" style="all: initial; transition-duration: 5s; color: red;">X</p>'
    const human = '<p id="copy" style="color: red; all: initial; transition-duration: 5s;">X</p>'
    const proposal = original.replace('red', 'blue')
    const report = mergeCoeditHtml({ base: original, human, ai: proposal })
    expect(report).toMatchObject({ status: 'conflict', html: proposal, retainedHuman: human, appliedHumanEdits: [] })
    expect(report.conflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'style.all', remoteField: 'style.color', remote: 'blue' }),
      expect.objectContaining({ field: 'style.color', remoteField: 'style.color', remote: 'blue' }),
    ]))
  })

  it('人稿修改 all 时保留标准属性顺序，AI 可独立修改 --brand', async () => {
    const original = '<p id="copy" style="all: initial; transition-duration: 5s; color: red; --brand: blue;">X</p>'
    const human = original.replace('initial', 'unset'), proposal = original.replace('blue', 'red')
    const { report, undoActor, session } = await createCoeditSession({ base: original, human, ai: proposal })
    expect(report).toMatchObject({ status: 'merged', conflicts: [] })
    expect(report.html).toContain('--brand: red;')
    expect(report.html).toContain('all: unset; transition-duration: 5s; color: red;')
    await undoActor('human')
    expect(session.read().model).toMatchObject({ source: proposal })
  })

  it('人稿清空自定义属性 --brand 时与 AI 改 all 独立合并且可撤销', async () => {
    const original = '<p id="copy" style="all: initial; --brand: blue; color: var(--brand, red);">X</p>'
    const human = original.replace('--brand: blue;', '--brand: ;'), proposal = original.replace('initial', 'unset')
    const { report, undoActor, session } = await createCoeditSession({ base: original, human, ai: proposal })
    expect(report).toMatchObject({ status: 'merged', conflicts: [] })
    expect(report.html).toContain('all: unset;')
    expect(report.html).toContain('--brand: ;')
    await expect(undoActor('human')).resolves.toMatchObject({ status: 'applied' })
    expect(session.read().model).toMatchObject({ source: proposal })
  })

  it('自定义属性末尾转义空格无法安全重拼时不静默误合并', () => {
    const original = '<p id="copy" style="all: initial; --brand: blue;">X</p>'
    const human = '<p id="copy" style="all: initial; --x: a\\;b\\ ; --brand: ;">X</p>'
    const proposal = original.replace('initial', 'unset')
    const report = mergeCoeditHtml({ base: original, human, ai: proposal })
    expect(report.status).toBe('unplaced')
    expect(report.html).toBe(proposal)
    expect(report.retainedHuman).toBe(human)
  })

  it('手改 all 前的属性不跨过 all，保留 AI 对后续属性的修改', () => {
    const original = '<p id="copy" style="color: red; all: initial; opacity: 1;">X</p>'
    const human = original.replace('red', 'blue'), proposal = original.replace('opacity: 1;', 'opacity: 0.5; --brand: ;')
    const report = mergeCoeditHtml({ base: original, human, ai: proposal })
    expect(report.status).toBe('merged')
    expect(report.html).toContain('color: blue; all: initial; opacity: 0.5;')
    expect(report.html).toContain('--brand: ;')
  })

  it('两侧都调换 transition 声明时整笔冲突，不能只撤销人稿文字', async () => {
    const original = '<p id="copy" style="transition: opacity 1s; transition-duration: 5s;">X</p>'
    const reversed = '<p id="copy" style="transition-duration: 5s; transition: opacity 1s;">X</p>'
    const human = reversed.replace('X', 'Y'), proposal = reversed.replace(';">', '; color: blue;">')
    const { session, report, undoActor } = await createCoeditSession({ base: original, human, ai: proposal })
    expect(report).toMatchObject({ status: 'conflict', html: proposal, retainedHuman: human, appliedHumanEdits: [] })
    const snapshot = session.read()
    await expect(undoActor('human')).rejects.toThrow('无法独立撤销')
    expect(session.read()).toEqual(snapshot)
  })

  it('只有人稿调换 transition 声明时，可独立撤销并保留 AI 改色', async () => {
    const original = '<p id="copy" style="transition: opacity 1s; transition-duration: 5s; color: red;">X</p>'
    const human = original.replace('transition: opacity 1s; transition-duration: 5s;', 'transition-duration: 5s; transition: opacity 1s;')
    const proposal = original.replace('red', 'blue')
    const { session, report, undoActor } = await createCoeditSession({ base: original, human, ai: proposal })
    expect(report.status).toBe('merged')
    expect(report.html).toContain('transition-duration: 5s; transition: opacity 1s;')
    await expect(undoActor('human')).resolves.toMatchObject({ status: 'applied' })
    expect(session.read().model).toMatchObject({ source: proposal })
  })

  it('两条 transition 声明之间的 color 不影响独立撤销人稿调序', async () => {
    const original = '<p id="copy" style="transition: opacity 1s; color: red; transition-duration: 5s;">X</p>'
    const human = '<p id="copy" style="transition-duration: 5s; color: red; transition: opacity 1s;">X</p>'
    const proposal = original.replace('red', 'blue')
    const { session, report, undoActor } = await createCoeditSession({ base: original, human, ai: proposal })
    expect(report.status).toBe('merged')
    expect(report.html).toContain('transition-duration: 5s; transition: opacity 1s;')
    await expect(undoActor('human')).resolves.toMatchObject({ status: 'applied' })
    expect(session.read().model).toMatchObject({ source: proposal })
  })

  it('合并了独立改值，但 AI 已继承跨族声明顺序时拒绝部分撤销', async () => {
    const original = '<p id="copy" style="transition: opacity 1s; color: red; opacity: 1;">X</p>'
    const reversed = original.replace('transition: opacity 1s; color: red;', 'color: red; transition: opacity 1s;')
    const human = reversed.replace('opacity: 1;', 'opacity: 0.5;')
    const proposal = reversed.replace('X', 'AI')
    const { session, report, undoActor } = await createCoeditSession({ base: original, human, ai: proposal })
    expect(report).toMatchObject({ status: 'merged', html: human.replace('X', 'AI') })
    const snapshot = session.read()
    await expect(undoActor('human')).rejects.toThrow('无法独立撤销')
    expect(session.read()).toEqual(snapshot)
  })

  it('AI 只改其他属性时，手改简写仍排在原长属性之前', () => {
    const original = '<p id="copy" style="margin: 1px; margin-left: 2px; color: red;">X</p>'
    const report = mergeCoeditHtml({ base: original, human: original.replace('1px', '3px'), ai: original.replace('red', 'blue') })
    expect(report.status).toBe('merged')
    const element = new DOMParser().parseFromString(report.html, 'text/html').getElementById('copy')!
    const css = element.getAttribute('style')!
    expect(css.trim()).toBe('color: blue; margin: 3px; margin-left: 2px;')
    // jsdom's inline parser drops a trailing longhand even on the original
    // fixture. Parse the unchanged declaration list through CSSOM instead.
    const sheet = new CSSStyleSheet()
    sheet.insertRule(`#copy { ${css} }`)
    const { style } = sheet.cssRules[0] as CSSStyleRule
    expect(style.marginLeft).toBe('2px')
    expect(style.marginRight).toBe('3px')
    expect(style.color).toBe('blue')
  })

  it('删除目标保留两处手改，不写入另一个同名标题', async () => {
    const input = { ...draft(), ai: card.replace('id="film"', 'id="other"') }
    const { report, session } = await createCoeditSession(input)
    expect(report).toMatchObject({ status: 'unplaced', html: input.ai, appliedHumanEdits: [],
      unplaced: [{ field: 'style', reason: 'missing', local: 'translate: 120px 64px;' },
        { field: 'text', reason: 'missing', local: manualTitle }] })
    check(session.read(), input.human, 1, 1, 0)
  })

  it('AI 将两处标识合在一个节点，两个来源都不落笔', () => {
    const original = '<p id="a">放映</p><p data-item="b">放映</p>'
    const human = '<p id="a">排片</p><p data-item="b">入场</p>'
    const proposal = '<p id="a" data-item="b">放映</p>'
    expect(mergeCoeditHtml({ base: original, human, ai: proposal })).toMatchObject({
      status: 'unplaced', html: proposal, appliedHumanEdits: [],
      unplaced: [{ local: '排片', reason: 'ambiguous' }, { local: '入场', reason: 'ambiguous' }],
    })
    const onlySecond = human.replace('排片', '放映')
    expect(mergeCoeditHtml({ base: original, human: onlySecond, ai: proposal })).toMatchObject({
      status: 'unplaced', html: proposal, unplaced: [{ local: '入场', reason: 'ambiguous' }],
    })
  })

  it('已定位父层下的同标签新内容不继承位移', () => {
    const original = '<main id="schedule"><p>演出</p></main>'
    const human = original.replace('<p>', '<p style="translate: 120px 64px;">')
    const proposal = original.replace('演出', '散场')
    expect(mergeCoeditHtml({ base: original, human, ai: proposal })).toMatchObject({
      status: 'unplaced', html: proposal, unplaced: [{ field: 'style', local: 'translate: 120px 64px;' }],
    })
  })

  it('保留标题内的 AI 换行缩进，后续手改使旧合并的定向撤销失效', async () => {
    const indented = ai.replace(title, `\n          ${title}\n        `)
    const { session, report, undoActor } = await createCoeditSession({ ...draft(), ai: indented })
    expect(report.html).toBe(moved(indented))
    const { documentId, epoch, revision } = session.readIdentity()
    const source = report.html.replace('周末放映安排', '更新后的安排')
    await session.execute({ documentId, epoch, actor: 'human', operationId: 'later', baseRevision: revision,
      mutation: { type: 'command', command: { type: 'markdown.replace', source } } })
    await expect(undoActor('human')).rejects.toThrow('当前稿不是本次合并结果')
    check(session.read(), source, 3, 3, 0)
  })

  it.each(['id="film"', 'class="film"', ''])('同构副本 %s 无法区分，不按下标选第一个', attributes => {
    const original = `<p ${attributes} style="translate: 0px 0px;">山谷小影展</p>`
    const proposal = `<div>${original}${original}</div>`
    const report = mergeCoeditHtml({ base: original, human: moved(original), ai: proposal })
    expect(report).toMatchObject({ status: 'unplaced', html: proposal, appliedHumanEdits: [],
      unplaced: [{ reason: 'ambiguous' }, { reason: 'ambiguous' }] })
  })
})
