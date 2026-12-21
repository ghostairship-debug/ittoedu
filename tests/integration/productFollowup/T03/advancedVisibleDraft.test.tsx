// @vitest-environment node
import { createRef } from 'react'
import { JSDOM } from 'jsdom'
import { expect, it, vi } from 'vitest'
import { GlxSourceEditor, type GlxSourceEditorHandle } from '../../../../src/renderer/glx/GlxSourceEditor'
import { teacherEdit, withProject } from '../glxFixture'

it.each([
  ['program.js', 'export const value = 42', 'export const value = 待完成('],
  ['data.json', '{"label":"标题"}', '{"label":"未完成的输入",'],
])('flushes unblurred %s source verbatim without automatic repair, then saves and cold opens the project', async (path, source, pending) => {
  const dom = new JSDOM('<!doctype html><body></body>')
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.stubGlobal('HTMLElement', dom.window.HTMLElement)
  const { cleanup, render, fireEvent, act } = await import('@testing-library/react/pure')
  try {
    await withProject({ [path]: source }, async ({ host, current, initial, reopen }) => {
      const ref = createRef<GlxSourceEditorHandle>()
      const dirty = vi.fn()
      const commit = vi.fn(async (value: string, expectedRevision: number) => {
        expect(expectedRevision).toBe(initial.revision)
        await teacherEdit(host, initial, project => { project.files[path] = value })
      })
      const editor = render(<GlxSourceEditor ref={ref} source={source} path={path} revision={initial.revision}
        onCommit={commit} onClose={() => {}} onDirtyChange={dirty} />)
      const code = editor.getByLabelText('原件源码')
      fireEvent.focus(code)
      fireEvent.change(code, { target: { value: pending } })
      expect(dirty).toHaveBeenLastCalledWith(true)
      expect((await current()).undoDepth).toBe(0)
      await act(async () => { expect(await ref.current!.flush()).toBe(true) })
      expect(commit).toHaveBeenCalledTimes(1)
      expect((await current()).undoDepth).toBe(1)
      editor.unmount()
      expect((await reopen()).files[path]).toBe(pending)
    })
  } finally { cleanup(); dom.window.close(); vi.unstubAllGlobals() }
})
