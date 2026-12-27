import type { MenuCommand } from '../../editing/commands/CommandMenu'

export interface DocumentTabPorts {
  save?(asCopy: boolean): void
  close(): void
  closeOthers(): void
  closeRight(): void
  closeAll(): void
  copyPath(): void
  locate?(): void
  reveal(): void
  openExternal(): void
  rename?(): void
}

const UNSAVED = '尚未保存到文件'

/** The operations of one open file tab: its right-click menu (M21). */
export function documentTabCommands(tab: { index: number; count: number; saved: boolean }, ports: DocumentTabPorts): MenuCommand[] {
  const file = tab.saved ? null : UNSAVED
  return [
    ...(ports.save ? [
      { id: 'tab.save', label: tab.saved ? '保存到原文件' : '保存', group: 'save', run: () => ports.save!(false) },
      { id: 'tab.save-as', label: '另存为…', group: 'save', run: () => ports.save!(true) },
    ] : []),
    ...(ports.rename ? [{ id: 'tab.rename', label: '重命名', group: 'file', run: ports.rename }] : []),
    { id: 'tab.close', label: '关闭', group: 'close', run: ports.close },
    { id: 'tab.close-others', label: '关闭其他', group: 'close', run: ports.closeOthers, disabledReason: tab.count < 2 ? '没有其他标签' : null },
    { id: 'tab.close-right', label: '关闭右侧', group: 'close', run: ports.closeRight, disabledReason: tab.index >= tab.count - 1 ? '右侧没有标签' : null },
    { id: 'tab.close-all', label: '全部关闭', group: 'close', run: ports.closeAll },
    { id: 'tab.copy-path', label: '复制路径', group: 'file', run: ports.copyPath, disabledReason: file },
    ...(ports.locate ? [{ id: 'tab.locate', label: '在工作空间定位', group: 'file', run: ports.locate }] : []),
    { id: 'tab.reveal', label: '在资源管理器中显示', group: 'file', run: ports.reveal, disabledReason: file },
    { id: 'tab.open-external', label: '用系统应用打开', group: 'file', run: ports.openExternal, disabledReason: file },
  ]
}
