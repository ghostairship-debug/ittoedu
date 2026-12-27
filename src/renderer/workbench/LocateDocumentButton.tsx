import { useState } from 'react'
import { DismissibleError } from '../ui/DismissibleError'

/** Locate the original editing session. Opening a saved path is a separate action. */
export function LocateDocumentButton({ documentId, documentName, onLocateDocument }: {
  documentId: string
  documentName?: string
  onLocateDocument?(documentId: string): void | Promise<void>
}) {
  const [failed, setFailed] = useState(false)
  const locate = async () => {
    setFailed(false)
    try { await onLocateDocument?.(documentId) }
    catch { setFailed(true) }
  }
  return <>
    <button type="button" disabled={!onLocateDocument} onClick={locate}>定位文档{documentName ? '：' + documentName : ''}</button>
    {!onLocateDocument && <small> 当前视图未连接文档定位</small>}
    {failed && <DismissibleError message="无法定位原编辑稿。若已关闭或改名，请在工作空间按当前文件名打开。" onDismiss={() => setFailed(false)} />}
  </>
}
