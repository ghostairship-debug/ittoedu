import type { ProjectData } from '../v2/guolingProject'

export const progressControl = '<details id="progress"><summary>进度</summary>' +
  '<div style="width:min(230px,70vw)"><output aria-live="polite">正在读取本机进度…</output>' +
  '<button disabled>保存进度</button><button disabled>恢复进度</button><button disabled>清除进度</button></div></details>'

export function hasReaderExercise(project: ProjectData) {
  return [...project.deck.pages, ...project.canvas.blocks].some(({ path }) => {
    const file = project.files[path]
    return typeof file === 'string' && file.includes('<form class="exercise" data-kind=')
  })
}

// Only collect the native exercise choices. Do not serialize arbitrary form
// values, custom game state, or an event log that would need to be replayed.
const exerciseProgress = `
  const answers = new Map()
  function itemKey(frame) {
    return JSON.stringify([frame.closest('[data-page]').dataset.page,frame.closest('[data-block]')?.dataset.block])
  }
  function exercise(frame, restore) {
    const key = itemKey(frame)
    const form = frame.contentDocument?.querySelector('form.exercise[data-kind]')
    if (!form) return
    const fields = [...form.querySelectorAll('input[name=option][type=radio],input[name=option][type=checkbox],input[type=range][name=value],select[name^="row-"]')]
    const choice = field => field.type === 'radio' || field.type === 'checkbox'
    const layout = JSON.stringify([form.dataset.kind,form.querySelector('h2')?.textContent,
      fields.map(field => [field.type,field.name,field.closest('label')?.textContent,field.min,field.max,field.step])])
    if (!restore) {
      answers.set(key,{layout,values:fields.map(field => choice(field) ? field.checked : field.value)})
      return
    }
    const answer = answers.get(key)
    if (!answer || answer.layout !== layout) return
    fields.forEach((field,i) => {
      if (choice(field)) field.checked = answer.values[i]
      else field.value = answer.values[i]
    })
    const feedback = form.querySelector('output.feedback'), reading = form.querySelector('output.reading')
    if (feedback) feedback.textContent = ''
    if (reading && fields[0]?.type === 'range') reading.textContent = fields[0].value
  }
  function captureQuestions() {
    for (const frame of document.querySelectorAll('iframe[data-view]')) if (loaded.has(frame)) exercise(frame,false)
    return [...answers]
  }
  function restoreQuestions(saved) {
    answers.clear()
    for (const [key,value] of saved) answers.set(key,value)
    for (const frame of document.querySelectorAll('iframe[data-view]')) if (loaded.has(frame)) exercise(frame,true)
  }
  document.addEventListener('load', event => {
    const frame = event.target
    if (frame.matches?.('iframe[data-view]') && !loaded.has(frame) && frame.contentDocument?.URL !== 'about:blank')
      exercise(frame,true)
  },true)`

// A save and its revision check share a single IndexedDB transaction across
// tabs. A cleared record keeps only the revision so a stale tab can't undo it.
export function readerProgress(project: ProjectData, states: boolean, cameras: boolean, variables = false) {
  const exercises = hasReaderExercise(project)
  const gated = project.deck.pages.some(p => p.requires)
  return `
  {
    const panel = byId('progress')
    const status = panel.querySelector('output')
    const [save,restore,clear] = panel.querySelectorAll('button')
    const tell = message => { status.textContent = message }
    const key = [location.pathname,${JSON.stringify(project.manifest.projectId)}]
    let revision = 0, db
    ${exercises ? exerciseProgress : ''}
    ${states ? `const initialBlocks = new Map([...document.querySelectorAll('[data-block]')].map(b => [b,b.hidden]))` : ''}
    const snapshot = () => ({...current()
      ${gated ? ',visited:[...journey.visited]' : ''}
      ${variables ? ',variables:[...variables.values]' : ''}
      ${states ? ',steps:pages.map(p => [p.dataset.page,p.dataset.state])' : ''}
      ${exercises ? ',answers:captureQuestions()' : ''}})
    function restorePosition(data) {
      ${states ? `for (const [id,step] of data.steps ?? []) {
        const page = pageFor(id)
        if (!page) continue
        const state = states.find(s => s.pageId === id && s.id === step)
        if (state) show(state)
        else if (!step) {
          delete page.dataset.state
          for (const block of page.querySelectorAll('[data-block]')) block.hidden = initialBlocks.get(block)
        }
      }` : ''}
      ${exercises ? 'restoreQuestions(data.answers ?? [])' : ''}
      journey.clear()
      ${variables ? 'if (data.variables) { variables.values.clear(); for (const [name,value] of data.variables) variables.api.setVariable(name,value) }' : ''}
      ${gated ? 'for (const id of data.visited ?? []) journey.visited.add(id)' : ''}
      ${cameras ? 'return cameras.find(c => c.id === data.cameraId && c.pageId === data.pageId && !c.block?.hidden)' : ''}
    }
    function resume(data) {
      if (!pageFor(data.pageId)) return tell('保存的页面已移除。可以清除旧进度。')
      busy(true)
      go(data.pageId,undefined,true,() => restorePosition(data)).then(ok => {
        busy(false)
        tell(ok ? '已恢复本机进度。' : '未能恢复进度，请检查原网页的进入条件。')
      })
    }
    function busy(value) { save.disabled = restore.disabled = clear.disabled = value }
    function unavailable() { tell('浏览器无法使用本机存储。仍可继续阅读。') }
    function access(action) {
      busy(true)
      try {
        const snapshotNow = action === save ? snapshot() : undefined
        const writing = action === save || action === clear
        const tx = db.transaction('readings',writing ? 'readwrite' : 'readonly')
        const store = tx.objectStore('readings')
        const read = store.get(key)
        let record, conflict = false
        read.onsuccess = () => {
          record = read.result ?? {revision:0}
          if (!writing) return
          if (revision !== record.revision) { conflict = true; return }
          record = {revision:revision+1,data:snapshotNow}
          store.put(record,key)
        }
        tx.onabort = () => { busy(false); tell('本机进度操作失败，请检查浏览器存储空间。') }
        tx.oncomplete = () => {
          busy(false)
          if (conflict) return tell('其他窗口已更改进度。请先恢复进度，再决定是否保存。')
          revision = record.revision
          if (action === clear) {
            ${exercises ? 'answers.clear()' : ''}
            tell('已清除本机进度。当前阅读位置保持不变。')
          } else if (!record.data) tell('本机还没有保存进度。')
          else if (action === restore) resume(record.data)
          else tell(action === save ? '已保存到本机。' : '本机有进度，可恢复后继续阅读。')
        }
      } catch { unavailable() }
    }
    save.onclick = () => access(save)
    restore.onclick = () => access(restore)
    clear.onclick = () => { if (confirm('清除本机保存的阅读进度？')) access(clear) }
    try {
      const open = indexedDB.open('glx-reading',1)
      open.onupgradeneeded = () => open.result.createObjectStore('readings')
      open.onsuccess = () => { db = open.result; access() }
      open.onerror = open.onblocked = unavailable
    } catch { unavailable() }
  }`
}
