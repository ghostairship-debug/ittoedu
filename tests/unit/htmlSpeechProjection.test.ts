// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it, onTestFinished } from 'vitest'
import { createHtmlProjection } from '../../src/shared/html/htmlFrameAuthoring'
import { writeHtmlTextOverrides } from '../../src/shared/html/liveEdit'
import { syncReadAloud } from '../../src/shared/html/syncReadAloud'

function open(source: string) {
  const { window } = new JSDOM(source, { runScripts: 'dangerously' })
  onTestFinished(() => window.close())
  return window.document
}

const card = `<header><button aria-label="朗读：A red fox." data-say="A red fox."></button></header>
  <p>A <mark>red</mark><br>fox.</p>`

it('links the local speaker on a live edit, redraw, undo and redo without rewriting the other card', () => {
  const doc = open('<article id="a">' + card + '</article><article id="b">' + card + '</article>')
  const view = createHtmlProjection(doc)
  const target = { selector: '#b mark', index: 0 }
  const say = () => Array.from(doc.querySelectorAll('button'), b => b.dataset.say)
  const change = (before: string, after: string) => {
    view.remember(target, before, after)
    view.apply({ ...target, before, after })
  }
  change('red', 'silver')
  expect(say()).toEqual(['A red fox.', 'A silver fox.'])
  expect(doc.querySelector('#b button')!.getAttribute('aria-label')).toBe('朗读：A silver fox.')
  const host = doc.querySelector('#b')!
  const observer = new doc.defaultView!.MutationObserver(() => {})
  observer.observe(host, { childList: true })
  host.innerHTML = card
  view.remount(observer.takeRecords())
  observer.disconnect()
  expect(say()).toEqual(['A red fox.', 'A silver fox.'])
  change('silver', 'red')
  expect(say()).toEqual(['A red fox.', 'A red fox.'])
  change('red', 'blue')
  expect(say()).toEqual(['A red fox.', 'A blue fox.'])
})

it('standalone reader keeps the original handler, view guards and nested formatting across page reuse', async () => {
  const body = '<div class="sentence">A <b>red</b> fox.<button data-text="A red fox." title="Read aloud" onclick="window.heard=this.dataset.text">Play</button></div>'
  const source = '<body><nav id="view">one</nav><main>' + body + '</main></body>'
  const guard = { view: { selector: '#view', text: 'one' } }
  const doc = open(writeHtmlTextOverrides(source, [
    { selector: '.sentence', index: 0, before: 'A ', after: 'The ', guard },
    { selector: '.sentence b', index: 0, before: 'red', after: 'little & clever', guard },
    { selector: '.sentence', index: 1, before: ' fox.', after: ' fox!', guard },
  ]))
  const play = () => {
    doc.querySelector('button')!.click()
    return Reflect.get(doc.defaultView!, 'heard')
  }
  expect(play()).toBe('The little & clever fox!')
  doc.querySelector('nav')!.textContent = 'two'
  await Promise.resolve()
  expect(play()).toBe('A red fox.')
  doc.querySelector('main')!.innerHTML = body
  doc.querySelector('nav')!.textContent = 'one'
  await Promise.resolve()
  expect(play()).toBe('The little & clever fox!')
})

it('does not overwrite an unrelated command, separate narration or a different card with identical text', () => {
  const doc = open('<article><p id="text">Water</p><button data-text="Water">Copy</button>' +
    '<button title="朗读" data-text="Listen to this example."></button></article>' +
    '<article><button data-tts="Water"></button><p>Water</p></article>' +
    '<section><div><span>Water</span><button data-tts="Water">▶</button></div><p id="plain">Water</p></section>' +
    '<section><p>Water</p><button data-tts="Water"></button><p id="ambiguous">Water</p></section>')
  for (const node of doc.querySelectorAll('#text, #plain, #ambiguous')) syncReadAloud(node.firstChild!, 'Milk')
  expect(Array.from(doc.querySelectorAll('button'), b => b.dataset.text ?? b.dataset.tts))
    .toEqual(['Water', 'Listen to this example.', 'Water', 'Water', 'Water'])
})
