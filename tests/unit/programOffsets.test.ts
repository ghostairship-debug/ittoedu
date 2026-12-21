// @vitest-environment node
import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { applyElementDragToSource } from '../../src/shared/html/v2/directEditFacade'
import { patchHtmlAuthoringRecords } from '../../src/shared/html/htmlAuthoringRecords'

it('returns only the horizontal axis to the web layout while preserving both buttons and the vertical edit', () => {
  const source = '<button id="east">东门</button><button id="west" style="translate: -12% 0px">西门</button>'
  const moved = patchHtmlAuthoringRecords(source, {
    east: { kind: 'text', binding: { kind: 'dom', baseline: '东门', path: [{ tag: 'button', index: 0, attributes: { id: 'east' } }] },
      overrides: { text: '东入口', style: { color: 'red' }, geometry: { control: true, translateX: 2, translateY: 16, width: 70 } } },
  })
  const reset = applyElementDragToSource(moved, 'east', { dx: -2, dy: 0 })
  expect(reset.applied).toBe(true)
  const { window } = new JSDOM(reset.source)
  try {
    const east = window.document.querySelector('button')!
    expect(east.textContent).toBe('东入口')
    expect(east.style.width).toBe('70px')
    expect(east.style.color).toBe('red')
    expect(east.style.translate).toBe('0px 16px')
    expect(window.document.querySelector<HTMLButtonElement>('#west')!.style.translate).toBe('-12% 0px')
  } finally { window.close() }
  expect(reset.source).not.toContain('cw-html-authoring')
  expect(moved).toContain('2px 16px')
})
