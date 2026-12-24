import type { ProjectData } from '../v2/guolingProject'
import { keySettings, presentationKey, presentationProjection, setupPresentationKeys } from '../../shared/workbench/glxPresentation'
import { escapeHtml } from './html'

export const previewRemote = `
    let remote
    const keyDirection = (${presentationKey.toString()})
    function command(step) {
      window.dispatchEvent(new CustomEvent('glx.presenter', {detail:{command:step < 0 ? 'previous' : 'next'}}))
    }
    window.addEventListener?.('message', event => {
      if (event.source !== parent) return
      if (event.data?.type === 'glx.remote.settings') {
        remote = event.data.settings
        window.removeEventListener('keydown',relay)
        if (remote?.enabled) window.addEventListener('keydown',relay)
      }
      if (event.data?.type === 'glx.remote.command' && remote?.enabled && remote.mode === 'command') command(event.data.step)
    })
    function relay(event) {
      const step = keyDirection(event, remote)
      if (!step) return
      if (remote.mode === 'command') command(step)
      else parent.postMessage({type:'glx.remote.turn',step},'*')
    }`

/** The reader receives stop order and reveal targets only on explicit export.
 * Keep program instances and their local state alive during every rewind. */
export function readerPresentation(project: ProjectData) {
  const routes = project.canvas.routes?.filter(route => route.stops.length) ?? []
  const gated = project.deck.pages.some(page => page.requires)
  const choices = routes.map((r, i) => '<button data-route="' + i + '">' + escapeHtml(r.name) +
    (r.initial ? '（默认）' : '') + '</button>').join('')
  const names = new Map(project.canvas.cameras.map(c=>[c.id,c.name]))
  const steps = routes.map(r => r.stops.map(s => ({ id: s.cameraId, label:s.label || names.get(s.cameraId), items: s.revealBlockIds ?? [] })))
  const controls = keySettings + (!choices ? '' : `<details id="present-route"><summary>讲解路线</summary><div>${choices}</div></details>
  <div id="present-steps" hidden><button id="present-prev">上一步</button>
  <select id="present-picker" aria-label="定位停靠点" style="max-width:min(45vw,220px);font:inherit"></select>
  <span role="status"></span>
  <button id="present-next">下一步</button><button id="present-start">重播本页</button>
  <button id="present-skip">跳过本页</button><button id="present-end">结束讲解</button></div>`)
  const styles = '.glx-remote div{max-width:min(86vw,280px);font:14px system-ui}.glx-remote label,.glx-remote small:not([hidden]){display:block;margin:6px 0}' +
    (choices ? '#present-steps{background:white;color:#132037;border-radius:6px;font:14px system-ui}#present-steps span{padding:4px}' : '')
  const runtime = `
    const remote = { enabled:false, mode:'step' }
    ;(${setupPresentationKeys.toString()})(document.querySelector('.glx-remote'),remote,()=>{})
    const keyDirection = (${presentationKey.toString()})
    function bindRemote(doc,frame) {
      doc.defaultView.addEventListener('keydown',event=>{
        if (frame?.closest('[hidden],[data-band-hidden],[inert]')) return
        const step = keyDirection(event,remote)
        if (!step) return
        if (remote.mode === 'command') {
          const win = frame?.contentWindow || active.querySelector('iframe[data-view]')?.contentWindow
          if (win) win.dispatchEvent(new win.CustomEvent('glx.presenter',{detail:{command:step < 0 ? 'previous':'next'}}))
          return
        }
        ${choices ? 'if (order) return turn(step,remote.mode === "page")' : ''}
        if (step < 0) reader.previous?.()
        else reader.next?.()
      })
    }
    bindRemote(document)
    ${choices ? `
    const routes = ${JSON.stringify(steps)}
    const reveal = (${presentationProjection.toString()})
    const bar = byId('present-steps'), status = bar.querySelector('[role=status]')
    const picker = byId('present-picker')
    picker.onchange = () => present(picker.selectedIndex)
    const original = new Map()
    let order, position, count, presenting
    function restore() {
      for (const [block,record] of original) {
        if (block.closest('[data-page]').dataset.state === record.state) block.hidden = record.hidden
      }
      original.clear()
    }
    function endPresentation() {
      if (!order || presenting) return
      restore()
      order = undefined
      bar.hidden = true
    }
    function pageEdge(step) {
      let n = position + step
      while (order[n]?.camera.pageId === order[position].camera.pageId) n += step
      return n
    }
    function present(n,total = 0) {
      if (!order[n]) return
      const {camera,items} = order[n]
      ${gated ? 'if (!canVisit(camera.pageId)) { picker.selectedIndex = position; return }' : ''}
      const page = pageFor(camera.pageId)
      restore()
      const {hiddenBlockIds,shownBlockIds} = reveal(order,n,total)
      for (const block of page.querySelectorAll('[data-block]')) {
        const id = block.dataset.block
        if (!hiddenBlockIds.includes(id) && !shownBlockIds.includes(id)) continue
        original.set(block,{hidden:block.hidden,state:page.dataset.state})
        block.hidden = hiddenBlockIds.includes(id)
      }
      position = n
      picker.selectedIndex = n
      count = total
      bar.hidden = false
      status.textContent = '第 ' + (n+1) + '/' + order.length + ' 站' + (items.length ? ' · 展开 ' + total + '/' + items.length : '')
      if (camera.block?.hidden) status.textContent += ' · 镜头目标已隐藏，显示全景'
      byId('present-prev').disabled = !n && !total
      byId('present-next').disabled = n === order.length - 1 && total === items.length
      byId('present-skip').disabled = !order[pageEdge(1)]
      byId('present-start').disabled = !total && pageEdge(-1)+1 === n
      presenting = true
      try { go(camera.pageId, camera.block?.hidden ? null : cameras.find(item => item.id === camera.id)) }
      finally { presenting = false }
    }
    function turn(step,whole) {
      const next = whole ? pageEdge(step) : position + step
      if (!whole && (step < 0 ? count > 0 : count < order[position].items.length)) present(position,count + step)
      else if (order[next]) present(next,step < 0 ? order[next].items.length : 0)
    }
    for (const button of byId('present-route').querySelectorAll('[data-route]')) {
      button.onclick = () => {
        ${gated ? 'if (!canVisit(cameras.find(c => c.id === routes[button.dataset.route][0].id).pageId)) return' : ''}
        picker.replaceChildren()
        order = routes[button.dataset.route].map(({id,label,items},index) => {
          picker.add(new Option((index+1) + ' · ' + label,String(index)))
          const camera = cameras.find(item => item.id === id)
          return {camera:{...camera,blockId:camera.block?.dataset.block},items}
        })
        present(0)
      }
    }
    byId('present-prev').onclick = () => turn(-1)
    byId('present-next').onclick = () => turn(1)
    byId('present-start').onclick = () => present(pageEdge(-1)+1)
    byId('present-skip').onclick = () => turn(1,true)
    byId('present-end').onclick = () => { endPresentation(); go(active.dataset.page,focus?.block?.hidden ? null : focus) }
    ` : ''}`
  return { controls, styles, runtime, routes: !!choices }
}
