// @vitest-environment node
import { expect, it } from 'vitest'
import { htmlBlock, withProject } from '../glxFixture'

it('creates, updates and removes a presentation state without rewriting the teacher program or geometry', async () => {
  const program = '<button style="background:#abc" onclick="this.textContent=42">课堂</button>'
  const block = htmlBlock('slide.html')
  await withProject({ 'slide.html': program, '.guoling/canvas.json': JSON.stringify({ blocks: [block], states: [], cameras: [] }) },
    async ({ host, current, history, inspect, reopen }) => {
      const state = { id: 'solution', pageId: 'start', name: '答案', initial: true, visibleBlockIds: [] }
      const change = async (operationId: string, operation: unknown) => {
        const snapshot = await current()
        const result = await host.tools.execute('edit', operationId, { name: 'project.edit',
          input: { operationId, expectedRevision: snapshot.revision, operations: [operation] } })
        expect(result).toMatchObject({ kind: 'read', data: { status: 'applied' } })
        expect((await current()).undoDepth).toBe(snapshot.undoDepth + 1)
        const project = await inspect()
        expect(project.files['slide.html']).toBe(program)
        expect(project.canvas.blocks).toEqual([block])
      }
      await change('add', { op: 'state.add', state })
      expect((await inspect()).canvas.states).toEqual([state])
      const patch = { name: '显示答案', visibleBlockIds: [block.id] }
      await change('update', { op: 'state.update', stateId: state.id, patch })
      expect((await inspect()).canvas.states).toEqual([{ ...state, ...patch }])
      await change('remove', { op: 'state.remove', stateId: state.id })
      expect((await inspect()).canvas.states).toEqual([])
      await history('undo')
      expect((await inspect()).canvas.states).toEqual([{ ...state, ...patch }])
      await history('redo')
      expect((await inspect()).canvas.states).toEqual([])
      await history('undo')
      const cold = await reopen()
      expect(cold.canvas).toMatchObject({ blocks: [block], states: [{ ...state, ...patch }] })
      expect(cold.files['slide.html']).toBe(program)
    })
})
