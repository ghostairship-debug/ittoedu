import { useMemo, useState } from 'react'
import { bytesToBase64 } from '../../../shared/base64'
import { fileResourceMime } from '../../../shared/document/fileResourceMime'
import { SourceCodeDiff } from './WorkspaceSourceDiff'
import { currentProgram, originalFiles, type ProgramComparison, type ProgramFileChange } from './programComparison'
import './OriginalProgramDiff.css'

function FileDetail({ file, original }: { file: ProgramFileChange; original: boolean }) {
  const { path, before, after } = file
  if (file.state === '原稿缺失') return <p>工程内缺少这个文件的原始内容，无法比较。</p>
  const mime = fileResourceMime(path)
  const image = original && mime.startsWith('image/')
  const text = !original || mime.startsWith('text/') || /\.(?:jsonl?|svg|xml|map)$/i.test(path)
  function preview(bytes: ProgramFileChange['before'], title: string) {
    return <figure>
      <figcaption>{title} · {bytes === undefined ? '无文件' : bytes.length.toLocaleString() + ' 字节'}</figcaption>
      {image && bytes && typeof bytes !== 'string' &&
        <img alt={title + ' · ' + path} src={'data:' + mime + ';base64,' + bytesToBase64(bytes)} />}
    </figure>
  }
  return <>
    {(!text || image) && <div className="program-diff__pair">{preview(before, '采用时原稿')}{preview(after, '所选来源')}</div>}
    {text && <SourceCodeDiff path={path} before={before ?? ''} after={after ?? ''}
      beforeName={original ? '采用时原稿' : '工程当前稿'} afterName={original ? '所选来源' : '采用后'} />}
  </>
}

function Changes({ changes, original = false }: { changes: ProgramFileChange[]; original?: boolean }) {
  const first = changes[0]
  const [selected, select] = useState(original && changes.length === 1 && (first.before?.length ?? 0) + (first.after?.length ?? 0) < 32000
    ? first.path : undefined)
  if (!changes.length) return null
  return <ul className="program-diff__files">{changes.map(file => {
    const open = selected === file.path
    return <li key={file.path}>
      <button type="button" aria-expanded={open} onClick={() => select(open ? undefined : file.path)}>
        <strong>{file.state}</strong><span>{file.path}</span>{open ? '收起' : '查看'}
      </button>
      {open && <FileDetail file={file} original={original} />}
    </li>
  })}</ul>
}

function TextChanges({ text }: Pick<NonNullable<ReturnType<typeof currentProgram>>, 'text'>) {
  const [limit, setLimit] = useState(10)
  if (!text.length) return null
  return <>
    <table className="program-diff__text" aria-label="画布手改文字">
      <thead><tr><th>手改文字</th><th>工程当前稿</th><th>采用后</th></tr></thead>
      <tbody>{text.slice(0, limit).map(({ key, before, after, kept }) => <tr key={key}>
        <th scope="row">{kept ? '保留手改' : before === after ? '文字相同' : '文字变化'}</th>
        <td>{before || '（空白）'}</td><td>{after || '（空白）'}</td>
      </tr>)}</tbody>
    </table>
    {limit < text.length && <button type="button" onClick={() => setLimit(limit + 20)}>查看更多手改文字</button>}
  </>
}

export function OriginalProgramDiff({ comparison }: { comparison: ProgramComparison }) {
  const program = useMemo(() => currentProgram(comparison), [comparison])
  const original = useMemo(() => originalFiles(comparison), [comparison])
  return <div className="program-diff">
    <section aria-label="工程内的网页">
      <h3>采用所选来源时</h3>
      <p>这里比较工程内的网页和画布手改记录。脚本和样式可能已合入 HTML。对比时不运行程序。</p>
      {program ? <>
        {!program.changes.length && !program.changedResources && <p>HTML、样式和模块源码相同。</p>}
        {!!program.changedResources && <p>同一引用下有 {program.changedResources} 项资源内容变化。</p>}
        <TextChanges text={program.text} />
        <Changes changes={program.changes} />
      </> : <p role="status">{comparison.incoming.unavailable ?? '未取得可对比的工程网页。'}</p>}
      {comparison.incoming.notices.map((message, i) => <p key={i}>{message}</p>)}
    </section>
    <section aria-label="网页原稿">
      <h3>采用时的原稿 → 所选来源</h3>
      {original ? <>
        <p>按相对于入口的路径比较，不含后来在工程内的手改。{original.changes.length} 个文件有差异，{original.same} 个相同。</p>
        {original.previousEntry !== original.nextEntry && <p>入口路径　{original.previousEntry} → {original.nextEntry}</p>}
        <Changes changes={original.changes} original />
      </> : <p>{comparison.current.authoring?.programOriginal
        ? '所选来源未提供原始文件。' : '工程未保留采用时的原稿，无法逐个比较原始文件。'}</p>}
    </section>
  </div>
}
