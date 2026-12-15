import type { MenuCommand } from './CommandMenu'

export type NewPageKind = 'scene' | 'slide-page' | 'flow-page' | 'spatial-page'

export interface PageCardCommandInput {
  /** Each card is a work root. A program's internal locations are never cards. */
  kind: 'scene' | 'page' | 'program'
  /** Position among the cards it can be moved between, and their number. */
  index: number
  count: number
  /** Why this page cannot be deleted (the last one), or null. */
  deleteBlocked: string | null
}

export interface PageCardCommandPorts {
  addScene(): void
  duplicate(): void
  rename(): void
  remove(): void
  move(delta: -1 | 1): void
}

/** The page bar and the editor's page list share the same root commands. */
export function pageCardCommands(input: PageCardCommandInput, ports: PageCardCommandPorts): MenuCommand[] {
  const scene = input.kind === 'scene'
  const noun = scene ? '场景' : input.kind === 'program' ? '程序' : '页面'
  return [
    ...(scene ? [{ id: 'page.new-scene', label: '在此页后新建演示页', group: 'create', run: ports.addScene }] : []),
    { id: 'page.duplicate', label: '创建副本', group: 'create', run: ports.duplicate },
    { id: 'page.rename', label: '重命名', group: 'edit', run: ports.rename },
    { id: 'page.move-before', label: '前移', group: 'order', run: () => ports.move(-1), disabledReason: input.index <= 0 ? '已是第一项内容' : null },
    { id: 'page.move-after', label: '后移', group: 'order', run: () => ports.move(1), disabledReason: input.index >= input.count - 1 ? '已是最后一项内容' : null },
    { id: 'page.delete', label: `删除${noun}`, group: 'danger', danger: true, run: ports.remove, disabledReason: input.deleteBlocked },
  ]
}

/** One "new page" menu for both workbench and editor, with the three supported page types. */
export function newPageCommands(add: (kind: Exclude<NewPageKind, 'scene'>) => void): MenuCommand[] {
  return [
    { id: 'page.add.slide', label: '演示页', group: 'page', run: () => add('slide-page') },
    { id: 'page.add.flow', label: '流式页面', group: 'page', run: () => add('flow-page') },
    { id: 'page.add.spatial', label: '无限画布', group: 'page', run: () => add('spatial-page') },
  ]
}

export interface StateCommandPorts {
  add(): void
  duplicate(): void
  rename(): void
  remove(): void
}

/** A scene's state buttons: 母版 (the base the states override) can only gain a state; a named state can be copied, renamed or deleted. */
export function stateCommands(master: boolean, ports: StateCommandPorts): MenuCommand[] {
  const onlyNamed = master ? '母版不能复制、改名或删除' : null
  return [
    { id: 'state.add', label: '新建状态', group: 'create', run: ports.add },
    { id: 'state.duplicate', label: '创建副本', group: 'create', run: ports.duplicate, disabledReason: onlyNamed },
    { id: 'state.rename', label: '重命名', group: 'edit', run: ports.rename, disabledReason: onlyNamed },
    { id: 'state.delete', label: '删除状态', group: 'danger', danger: true, run: ports.remove, disabledReason: onlyNamed },
  ]
}
