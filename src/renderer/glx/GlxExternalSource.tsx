import { useState } from 'react'
import { Download, FileInput, FolderOpen, Link2, Link2Off, Pause, Play, RefreshCw } from 'lucide-react'
import type {
  GlxExternalCommand as Command, GlxExternalResult as Result, GlxExternalSession as Session,
} from '../../shared/workbench/glxExternal'
import { useGlxAiFocus } from './useGlxAiFocus'

type Upstream = NonNullable<Result['upstreams']>[number]
type Send = (command: Command) => void
const versionLabel = { saved: '已保存版', current: '当前稿' }
const extension = (path: string) => path.split('.').at(-1)?.toLowerCase()
const identity = ({ documentId, epoch, sourcePath }: Upstream) => JSON.stringify([documentId, epoch, sourcePath])

function Returns({ session, sourcePath, send }: { session?: Session; sourcePath?: string; send: Send }) {
  const review = { action: 'review', ...(session ? { sessionId: session.sessionId } : sourcePath ? { sourcePath } : {}) } as const
  return <div className="glx-external-row">
    <button onClick={() => send(review)}><FileInput size={15} />{sourcePath ? '对照返回文件' : '对照返回 ZIP'}</button>
    {!sourcePath && <button onClick={() => send({ ...review, directory: true })}><FolderOpen size={15} />对照返回目录</button>}
  </div>
}

interface CreateProps {
  files: string[]; path: string; destinations: Upstream[]; link: boolean; send: Send; streaming?: boolean; media?: string[]
}

export function NewExternal({ files, path, destinations, link, send, streaming, media }: CreateProps) {
  const [file, setFile] = useState(path)
  const [upstreamId, setUpstream] = useState('')
  const [version, setVersion] = useState<Session['version']>(link ? 'saved' : 'current')
  const [scope, setScope] = useState<'file' | 'related' | 'project'>(streaming ? 'project' : 'file')
  const [additionalFiles, include] = useState<string[]>([])
  const sourcePath = !link && scope === 'project' ? undefined : file
  const candidates = destinations.filter(d => extension(d.sourcePath) === extension(file))
  const upstream = candidates.find(d => identity(d) === upstreamId)
  const valid = !sourcePath || files.includes(sourcePath)
  return <article>
    <h3>{link ? '关联已保存的来源' : '取出当前版本，保留合回基稿'}</h3>
    {!link && <div className="glx-external-row">
      <button aria-pressed={scope === 'file'} onClick={() => setScope('file')}>单个原件</button>
      <button aria-pressed={scope === 'related'} onClick={() => setScope('related')}>原件与依赖 ZIP</button>
      <button aria-pressed={scope === 'project'} onClick={() => setScope('project')}>完整工程 ZIP</button>
    </div>}
    {sourcePath && <label>工程内原件
      <select value={file} onChange={e => { setFile(e.target.value); setUpstream(''); include([]) }}>
        {!valid && <option value={file} disabled>{file} · {streaming && file === path ? '流式媒体' : '已移除'}</option>}
        {files.map(name => <option key={name}>{name}</option>)}
      </select>
    </label>}
    {!valid && streaming && file === path && <p>单个流式媒体请从“交付作品”取出，也可一并取出完整工程。</p>}
    {link && <label>从哪里更新
      <select value={upstreamId} onChange={e => { setUpstream(e.target.value); setVersion('saved') }}>
        <option value="">选择磁盘文件…</option>
        {candidates.map(d => <option key={identity(d)} value={identity(d)}>
          {d.title} · {d.sourcePath}{d.dirty ? ' · 有未保存修改' : ''}
        </option>)}
      </select>
    </label>}
    {(!link || upstream) && <label>{link ? '首次采用的版本' : '取出版本'}
      <select value={version} onChange={e => setVersion(e.target.value as Session['version'])}>
        <option value="current">当前稿 · 含已应用但未保存的修改</option>
        <option value="saved">已保存版</option>
      </select>
    </label>}
    {link ? <>
      <p>只关联所选原件。首次对照后跟随来源的保存，遇到冲突时留待确认。可随时暂停、手动核对或断开并保留当前稿。</p>
      <div><button className="primary-button" disabled={!valid || !!upstreamId && !upstream} onClick={() =>
        send({ action: 'link', sourcePath: file, version, ...(upstream && {
          upstream: { documentId: upstream.documentId, epoch: upstream.epoch, sourcePath: upstream.sourcePath },
        }) })}><Link2 size={15} />{upstream ? '关联所选原件' : '选择文件并关联'}</button></div>
    </> : <>
      <p>{scope === 'project' ? '按工程原有目录取出源文件和已采用的资源。构建工具、外部服务等仍需原环境。'
        : scope === 'related' ? '按原目录取出工程内依赖，包括用到的完整工作簿。动态路径会带上同目录中与表达式匹配的文件。'
        : '只取出这一份。需要一并交出脚本、资源或关联工作簿时，请选原件与依赖 ZIP。'}取出的副本不会自动更新工程。</p>
      {scope === 'related' && <details>
        <summary>补充运行时才知道路径的文件{additionalFiles.length ? '（已选 ' + additionalFiles.length + ' 份）' : ''}</summary>
        <label>一并取出
          <select multiple value={additionalFiles} onChange={event => include(Array.from(event.target.selectedOptions, o => o.value))}>
            {[...files, ...media ?? []].filter(name => name !== file).map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
      </details>}
      <div><button className="primary-button" disabled={!valid}
        onClick={() => send({ action: 'checkout', version, sourcePath, ...(scope === 'related' && {
          dependencies: true, ...(additionalFiles.length > 0 && { additionalFiles }),
        }) })}>
        <Download size={15} />{scope === 'project' ? '取出完整工程' : scope === 'related' ? '取出原件与依赖' : '取出副本'}</button></div>
      <div className="glx-external-box">
        <strong>已有外改文件</strong>
        <p>之前在这里取出过，请从左侧选择对应记录。找不到基稿时可先对照双方，再决定是否采用。</p>
        {valid && <Returns send={send} sourcePath={scope === 'related' ? undefined : sourcePath} />}
      </div>
    </>}
  </article>
}

export function ExternalSession({ session, send, onReference }: {
  session: Session; send: Send; onReference(action: () => Promise<void>): void
}) {
  const { sessionId, sourcePath, linked, paused, pending, revision, version, origin, material } = session
  const [removing, remove] = useState(false)
  const [versionId, selectVersion] = useState('')
  const sourceVersion = versionLabel[version] + (revision === undefined ? '' : ' · 修订 ' + revision)
  const addReference = useGlxAiFocus(sourcePath ? {
    kind: 'external', path: sourcePath, label: material ? '跨稿副本' : linked ? '关联来源' : '取出副本',
    sessionId, sourceVersion, pending, paused: linked ? paused : undefined,
  } : undefined)
  return <article>
    <div className="glx-external-row">
      <h3 className="glx-external-grow">{material ? '跨稿副本' : session.bundleEntry ? session.bundleEntry + ' 与依赖' : sourcePath || '完整工程'}</h3>
      {sourcePath && <button onClick={() => onReference(addReference)}>引用到助手</button>}
    </div>
    <div className="glx-external-box">
      <strong>{material ? '独立副本 · 不自动跟随' : linked ? paused ? '已暂停跟随' : '跟随来源保存' : '独立工作副本'}</strong>
      <p>{origin}</p>
      <small>{sourceVersion}</small>
      {session.message && <p>{session.message}</p>}
      {pending > 0 && <div><button className="primary-button"
        onClick={() => send({ action: 'recover', sessionId })}>{material ? '继续审阅 ' + pending + ' 处更新'
          : '继续核对 ' + pending + ' 处未合回手改'}</button></div>}
    </div>
    {material ? <>
      <p>可审阅所选来源文件或已打开工程中的原件和依赖。来源工程打开时，以已应用的当前稿为准。采用更新后保留本工程里的摆放和互动去向。</p>
      {!pending && <div><button className="primary-button" onClick={() => send({ action: 'refresh', sessionId })}>
        <RefreshCw size={15} />审阅更新</button></div>}
    </> : linked ? <>
      {!pending && !!session.versions?.length && <label>固定到哪一版
        <select value={versionId} onChange={event => selectVersion(event.target.value)}>
          <option value="">关联时版本</option>
          {session.versions.map(({ id, at }, index, all) => <option key={id} value={id}>
            {new Date(at).toLocaleString('zh-CN')} · 第 {all.length - index} 次更新
          </option>)}
        </select>
      </label>}
      <div className="glx-external-row">
        {!pending && <button onClick={() => send({ action: 'refresh', sessionId })}><RefreshCw size={15} />手动核对</button>}
        {!pending && session.hasBaseline && <button onClick={() => send({ action: 'pin', sessionId, versionId: versionId || undefined })}>
          {versionId ? '固定到所选版本' : '固定到关联时版本'}</button>}
        <button onClick={() => send({ action: paused ? 'resume' : 'pause', sessionId })}>
          {paused ? <><Play size={15} />恢复跟随</> : <><Pause size={15} />暂停跟随</>}</button>
        <button onClick={() => send({ action: 'retarget', sessionId })}><FolderOpen size={15} />重选来源文件</button>
      </div>
      <p>{pending ? '已有待处理修改。先核对这些内容，再查看来源的后续更新。'
        : paused ? '当前内容保持固定，手动核对可查看来源后续保存的版本。'
        : '关联仅跟随来源保存。文件移动或失联时，重选文件即可重新核对。'}</p>
    </> : <>
      <p>{session.hasBaseline ? '对照这次取出的基稿、当前工程和返回版本，确认后才会写入。'
        : '这份回件没有取出时的原稿。请核对差异，确认后才会写入。'}</p>
      <Returns session={session} send={send} sourcePath={sourcePath} />
    </>}
    <div className="glx-external-row">
      {!material && session.hasBaseline && <button onClick={() => send({ action: 'baseline', sessionId })}>
        <Download size={15} />取出{linked ? '关联时' : '交出时'}基稿</button>}
      <button onClick={() => remove(true)}>
        <Link2Off size={15} />{material ? '移除记录' : linked ? '断开并保留当前稿' : '移除取出记录'}</button>
    </div>
    {removing && <div className="glx-external-box">
      <strong>移除后无法再从这里找回记录{session.versions?.length ? '、' + session.versions.length + ' 份关联历史' : ''}
        {pending ? '和 ' + pending + ' 处待处理差异' : ''}。工程当前稿保留。</strong>
      <div className="glx-external-row">
        <button onClick={() => remove(false)}>保留记录</button>
        <button className="glx-external-warning" onClick={() => send({ action: 'unlink', sessionId })}>确认移除</button>
      </div>
    </div>}
  </article>
}
