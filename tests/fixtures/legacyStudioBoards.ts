import { exampleBoard as legacyBoard } from '../../src/renderer/workbench/studio/boardExamples'

export { legacyBoard }

export function restoreLegacyBoard(workspace: string, kind: Parameters<typeof legacyBoard>[0] = 'research') {
  const data = { active: 'example', items: [{ id: 'example', board: legacyBoard(kind) }] }
  localStorage.setItem('guoling.studio.v1:' + workspace, JSON.stringify(data))
}
