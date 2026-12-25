import { expect, it } from 'vitest'
import { componentSource } from '../../src/main/workbench/execution/componentSource'

const caller = `import { Board as Grid } from '../features/Board'
export const App = () => <Grid items={[]} onPick={console.log} />`
const props = 'export interface Props { items: string[]; onPick(key: string): void; color?: string }'
const styles = 'button { color: red }'
const project = () => new Map([['pages/Desk.tsx', caller], ['shared/types.ts', props], ['base.css', styles]])

it('keeps the original caller, exported props and CSS when resolving a named component', () => {
  expect(componentSource(project())).toEqual({ output: 'features/Board.tsx', sampled: false,
    context: `pages/Desk.tsx\n${caller}\n\nshared/types.ts\n${props}\n\nbase.css\n${styles}` })
})

it('resolves repeated uses of one component only when one props declaration fits all callers', () => {
  const files = project().set('pages/Other.tsx', caller.replace('items={[]}', 'items={[]} color="red"'))
  expect(componentSource(files)?.output).toBe('features/Board.tsx')
  expect(componentSource(files.set('pages/Other.tsx', caller.replace('items={[]}', 'rows={[]}')))).toBeUndefined()
})

it('shows representative rows in the model input without altering the original project', () => {
  const data = Array.from({ length: 50 }, (_, i) => ({ label: 'example-' + i, change: i === 18 ? -1 : i, active: i !== 21 }))
  const source = 'export const values = ' + JSON.stringify(data) + '\nexport const mode = 2'
  const files = new Map([
    ['app.tsx', "import Tile from './Tile.tsx'; export default <Tile values={[]} />"],
    ['props.ts', 'export type Config = { values: unknown[] }'],
    ['data.ts', source],
  ])
  const result = componentSource(files)
  expect(result?.output).toBe('Tile.tsx')
  expect(result?.sampled).toBe(true)
  expect(result?.context).toContain('不能据此统计')
  expect(result?.context).toContain('export const mode = 2')
  for (const i of [0, 1, 18, 21, 49]) expect(result?.context).toContain(JSON.stringify(data[i]))
  expect(result?.context).not.toContain(JSON.stringify(data[36]))
  expect(files.get('data.ts')).toBe(source)
  const computed = source.replace('example-36"', 'example-36" + suffix')
  expect(componentSource(files.set('data.ts', computed))?.context).toContain(computed)
})

it('leaves existing components, ambiguous targets or props, and unsupported project inputs to ordinary handling', () => {
  for (const files of [
    project().set('features/Board/index.tsx', 'export const Board = () => null'),
    project().set('features/board.tsx', 'export const Board = () => null'),
    project().set('pages/Desk.tsx', caller.replaceAll('Grid', 'div')),
    project().set('pages/Other.tsx', caller.replace('../features/Board', './OtherGrid')),
    project().set('shared/types.ts', props + '\nexport type Other = { items: string[]; onPick(): void }'),
    project().set('pages/Desk.tsx', caller.replace('items={[]}', '{...all}')),
    project().set('pages/Desk.tsx', caller.replace('../features', '../../outside')),
    project().set('pages/Desk.tsx', caller.replace('import {', 'import type {')),
    project().set('pages/Desk.tsx', caller.replace('items={[]}', 'rows={[]}')),
    project().set('pages/Desk.tsx', caller + '{'),
    project().set('notes.md', 'other context'),
  ]) expect(componentSource(files)).toBeUndefined()
})
