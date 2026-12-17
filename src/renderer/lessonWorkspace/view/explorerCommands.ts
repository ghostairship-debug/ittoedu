import type { MenuCommand } from '../../editing/commands/CommandMenu'

export type ExplorerCreateType = 'create-markdown' | 'create-course' | 'create-text' | 'create-html' | 'mkdir'

export interface ExplorerCommandPorts {
  create(type: ExplorerCreateType): void
  importFlow?(): void
  importHtml(): void
  openExternal(): void
  openFolder?(): void
  editSvgSource?(): void
  placeOriginal?: { label: string; run(): void }
  links?(): void
  versions?(): void
  rename(): void
  copy(): void
  cut(): void
  paste(): void
  copyTo(): void
  moveTo(): void
  trash(): void
  copyPath(): void
  reveal(): void
}

/** The explorer's 新建 items, shared by its 新建 menu and its right-click menu (M21). */
export function explorerNewCommands(blocked: string | null, ports: Pick<ExplorerCommandPorts, 'create'>): MenuCommand[] {
  return [
    { id: 'file.new-folder', label: '新建文件夹', group: 'new', run: () => ports.create('mkdir'), disabledReason: blocked },
    { id: 'file.new-markdown', label: '新建 MD 文档', group: 'new', run: () => ports.create('create-markdown'), disabledReason: blocked },
    { id: 'file.new-text', label: '新建 TXT 文档', group: 'new', run: () => ports.create('create-text'), disabledReason: blocked },
    { id: 'file.new-course', label: '新建 果铃工程', group: 'new', run: () => ports.create('create-course'), disabledReason: blocked },
  ]
}

/**
 * The right-click menu of the explorer: what the selection offers, with the reason an item cannot run now.
 * `blocked` is set while the workspace is not ready or another file operation runs.
 */
export function explorerContextCommands(state: { blocked: string | null; selected: number; pptx: boolean; htmlImport: 'pick' | 'selected' | null; externalFile: boolean; externalBlocked?: string | null; flowImport?: boolean; clipboard: number }, ports: ExplorerCommandPorts): MenuCommand[] {
  const busy = state.blocked
  const any = state.selected ? null : '请先选择文件或文件夹'
  const one = state.selected === 1 ? null : '请只选择一项'
  return [
    ...(ports.openFolder ? [{ id: 'file.open-folder', label: '作为工作空间打开', group: 'open', run: ports.openFolder, disabledReason: busy ?? one }] : []),
    ...(ports.editSvgSource ? [{ id: 'file.edit-svg-source', label: '编辑 SVG 源码', group: 'open', run: ports.editSvgSource, disabledReason: busy ?? one }] : []),
    ...(ports.placeOriginal ? [{ id: 'file.place-original', ...ports.placeOriginal, group: 'open', disabledReason: busy ?? one }] : []),
    ...(state.flowImport && ports.importFlow ? [{ id: 'file.import-flow', label: '导入为可编辑 Flow', group: 'open', run: ports.importFlow, disabledReason: busy }] : []),
    ...(state.externalFile ? [{ id: 'file.open-external', label: '使用系统默认应用打开', group: 'open', run: ports.openExternal, disabledReason: busy ?? one ?? state.externalBlocked ?? null }] : []),
    ...(state.htmlImport ? [{ id: 'file.import-html', label: state.htmlImport === 'selected' ? '作为互动页导入' : '导入 HTML 页面…', group: 'open', run: ports.importHtml, disabledReason: busy }] : []),
    ...explorerNewCommands(busy, ports),
    ...(ports.links ? [{ id: 'file.links', label: '文件关联', group: 'project', run: ports.links, disabledReason: busy }] : []),
    ...(ports.versions ? [{ id: 'file.versions', label: '本地版本', group: 'project', run: ports.versions, disabledReason: busy }] : []),
    { id: 'file.rename', label: '重命名', shortcut: 'F2', group: 'edit', run: ports.rename, disabledReason: busy ?? one },
    { id: 'file.copy', label: '复制', shortcut: 'Ctrl+C', group: 'edit', run: ports.copy, disabledReason: busy ?? any },
    { id: 'file.cut', label: '剪切', shortcut: 'Ctrl+X', group: 'edit', run: ports.cut, disabledReason: busy ?? any },
    { id: 'file.paste', label: '粘贴', shortcut: 'Ctrl+V', group: 'edit', run: ports.paste, disabledReason: busy ?? (state.clipboard ? null : '还没有复制或剪切的文件') },
    { id: 'file.copy-to', label: '复制到…', group: 'move', run: ports.copyTo, disabledReason: busy ?? any },
    { id: 'file.move-to', label: '移动到…', group: 'move', run: ports.moveTo, disabledReason: busy ?? any },
    { id: 'file.trash', label: '删除', shortcut: 'Delete', group: 'move', danger: true, run: ports.trash, disabledReason: busy ?? any },
    { id: 'file.copy-path', label: '复制路径', group: 'path', run: ports.copyPath, disabledReason: any },
    { id: 'file.reveal', label: '在系统中定位', group: 'path', run: ports.reveal, disabledReason: busy ?? one },
  ]
}
