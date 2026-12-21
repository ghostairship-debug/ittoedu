import type { OpcPackage } from '@web-ppt/core'
import { strFromU8 } from 'fflate'
import { xmlAll, xmlChildren, xmlFirst } from '../project/pptxPackage'

// The SDK only puts native controls in its HTML view. Resolve package blobs
// while the deck is alive, so the document is playable after closing the app.
export async function portableSlide(svg: string, pkg: OpcPackage) {
  const resources = /(?:\b(?:src|href|poster)=["']|url\(["']?)(blob:[^"')<>\s]+)/gi
  const urls = new Map<string, string>()
  for (const [, url] of svg.matchAll(resources)) {
    if (urls.has(url)) continue
    const asset = pkg.assets?.[url]
    if (!asset) throw new Error('无法读取幻灯片中的媒体。')
    const blob = new Blob([Uint8Array.from(asset.bytes)], { type: asset.mime })
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
    urls.set(url, data)
  }
  return svg.replace(resources, (match, url) => match.slice(0, -url.length) + urls.get(url))
}

export const mediaControls = `<script>
  (function(){
    const pause=()=>document.querySelectorAll('audio,video').forEach(media=>media.pause())
    new IntersectionObserver(([page])=>{if(!page.isIntersecting)pause()}).observe(document.body)
    addEventListener('pagehide',pause)
    document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()})
    for(const toggle of document.querySelectorAll('[data-media-toggle]')){
      const sound=toggle.querySelector('audio')
      if(!sound)continue
      const update=()=>toggle.setAttribute('aria-label',sound.paused?'播放音频':'暂停音频')
      toggle.setAttribute('role','button')
      toggle.setAttribute('tabindex','0')
      sound.onplay=sound.onpause=update
      update()
      toggle.onclick=()=>sound.paused?sound.play().catch(()=>toggle.setAttribute('aria-label','播放失败，点击重试')):sound.pause()
      toggle.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();toggle.onclick()}}
    }
  })()
</script>`

// Direct shape-click visibility sets are separate from the SDK's linear
// animation sequence. Only project independent sets with a definite target.
export function clickVisibility(sheet: Uint8Array, svg: string) {
  if (!sheet) return ''
  const source = strFromU8(sheet)
  if (!source.includes('style.visibility')) return ''
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  const timing = xmlFirst(doc, 'timing')
  if (!timing) return ''
  const ids = [...svg.matchAll(/\bdata-el="(\d+)"/g)].map(match => match[1])
  const changes: [number, number, boolean][] = []
  for (const set of xmlAll(timing, 'set')) {
    const behavior = xmlFirst(set, 'cBhvr')
    if (!behavior || xmlFirst(behavior, 'attrName')?.textContent !== 'style.visibility') return ''
    const time = xmlFirst(behavior, 'cTn')
    if (!time || !['0', '1'].includes(time.getAttribute('dur') ?? '') || time.getAttribute('fill') !== 'hold') return ''
    const target = xmlChildren(behavior).find(n => n.localName === 'tgtEl')
    const to = target && xmlFirst(target, 'spTgt')?.getAttribute('spid')
    const value = xmlFirst(set, 'strVal')?.getAttribute('val')
    const events = xmlAll(time, 'cond')
    for (let p = set.parentElement; p && p !== timing; p = p.parentElement) {
      if (p.localName !== 'cTn') continue
      const list = xmlChildren(p).find(n => n.localName === 'stCondLst')
      if (list) events.push(...xmlAll(list, 'cond'))
    }
    if (events.some(event => !['', '0'].includes(event.getAttribute('delay') ?? ''))) return ''
    const triggers = events.filter(e => e.hasAttribute('evt'))
    if (triggers.length !== 1 || triggers[0].getAttribute('evt') !== 'onClick') return ''
    const from = xmlFirst(triggers[0], 'spTgt')?.getAttribute('spid')
    if (!from || !to || !['visible', 'hidden'].includes(value ?? '') || (from === to && value === 'visible')) return ''
    if ([from, to].some(id => ids.filter(key => key === id).length !== 1) || changes.some(([, id]) => id === Number(to))) return ''
    changes.push([Number(from), Number(to), value === 'visible'])
  }
  if (!changes.length) return ''
  return `<script>
    (function(){
      const shape=id=>document.querySelector('svg [data-el="'+id+'"]')
      for(const [from,to,show] of ${JSON.stringify(changes)}){
        const trigger=shape(from),target=shape(to)
        if(show)target.style.visibility='hidden'
        trigger.style.cursor='pointer'
        trigger.setAttribute('tabindex','0')
        trigger.setAttribute('role','button')
        const apply=()=>{
          target.style.visibility=show?'visible':'hidden'
          if(!show)target.querySelectorAll('audio,video').forEach(media=>media.pause())
        }
        trigger.addEventListener('click',apply)
        trigger.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();apply()}})
      }
    })()
  </script>`
}
