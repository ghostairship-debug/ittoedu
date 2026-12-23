import { DismissibleError } from '../../ui/DismissibleError'
import { useId, useState } from 'react'
import { officeSourceLabel } from '../../../shared/workbench/officeFields'
import type { OfficeFieldRecoveryChoice } from '../../../shared/workbench/officeFieldRecovery'
import type { WorkspaceOfficeLinksRequest, WorkspaceOfficeLinksResponse } from '../../../shared/workbench/workspaceOfficeLinks'
import type { WorkspaceVersion } from '../../../shared/workbench/workspaceVersions'
import { sameWorkspacePath } from '../../../shared/workspaceIdentity'
import { useWorkspaceMediaSource } from '../../lessonWorkspace/workspaceMediaSourceContext'

type Request = Extract<WorkspaceOfficeLinksRequest['request'], { action: 'compare' | 'recover' }>
type Comparison = WorkspaceOfficeLinksResponse['recovery']

function excerpt(paragraph: string, start: number, text: string) {
  return <>{paragraph.slice(0, start)}<mark>{text}</mark>{paragraph.slice(start + text.length)}</>
}

export function OfficeFieldRecoveryPanel({ current, paths, versions, busy, disabled, run, error, back }: {
  current: WorkspaceOfficeLinksResponse; paths?: string[]; versions?: WorkspaceVersion[]
  busy: boolean; disabled: boolean; error: string; back(): void
  run(request: Request): Promise<Comparison>
}) {
  const { directory } = useWorkspaceMediaSource()
  const [source, setSource] = useState('')
  const [preview, setPreview] = useState<Comparison>()
  const [choices, setChoices] = useState<OfficeFieldRecoveryChoice[]>([])
  const key = useId()
  const history = versions?.flatMap(({ name, commit, files }) => files.map(({ path }) => ({
    value: commit + ':' + path, label: name + ' · ' + commit.slice(0, 8) + ' · ' + path, baseline: { path, commit },
  })))
  const copies = paths?.filter(path => /\.pptx$/i.test(path) && !sameWorkspacePath(current.binding.path,
    directory ? directory.replace(/[\\/]$/, '') + '/' + path : path))
  const baseline = history?.find(item => item.value === source)?.baseline ?? (copies?.includes(source) ? { path: source } : undefined)
  const available = !!(history?.length || copies?.length)
  const paragraphs = new Map(current.inspection.paragraphs.map(item => [item.id, item.text]))
  function select(id: string, choice?: OfficeFieldRecoveryChoice) {
    setChoices(previous => {
      const others = previous.filter(item => item.id !== id)
      if (!choice) return others
      const { paragraphId, start, text } = choice
      return [...others, { id, paragraphId, start, text }]
    })
  }
  async function compare() {
    if (!baseline) return
    setPreview(undefined); setChoices([])
    setPreview(await run({ action: 'compare', ...baseline }))
  }
  return <section className="office-field-recovery" aria-label="找回关联">
    <fieldset disabled={busy || disabled}>
      <p>其他软件另存后，关联可能消失。选一份仍有关联的旧稿，对照当前幻灯片找回来源。</p>
      <div className="office-field-recovery__source">
        <label>对照旧稿<select value={source} disabled={!available} onChange={event => {
          setSource(event.currentTarget.value); setPreview(undefined); setChoices([])
        }}>
          <option value="">{available ? '选择带有关联的 .pptx' : !versions || !copies ? '正在查找…' : '未找到可对照的旧稿'}</option>
          {!!history?.length && <optgroup label="本地版本">
            {history.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </optgroup>}
          {!!copies?.length && <optgroup label="工作空间中的旧稿">
            {copies.map(path => <option key={path} value={path}>{path}</option>)}
          </optgroup>}
        </select></label>
        <button type="button" disabled={!baseline} onClick={() => void compare()}>对比关联</button>
      </div>
      {!available && versions && copies && <p>请将带有关联的旧稿放入工作空间后重新打开此面板，也可以返回后手动关联。</p>}
      {preview && <>
        <p role="status">{!preview.missing.length ? preview.retained
          ? '旧稿中的 ' + preview.retained + ' 处关联都还在。' : '这份旧稿没有可找回的关联，请换一份旧稿。'
          : '已保留 ' + preview.retained + ' 处，缺少 ' + preview.missing.length + ' 处。请逐项核对，只补回选中的关联。'}</p>
        {!!preview.missing.length && <div className="office-field-recovery__list">
          {preview.missing.map(({ field, label, paragraph, candidates, issue }) => {
            const selected = choices.find(choice => choice.id === field.id)
            const from = field.source.path + ' · ' + officeSourceLabel(field.source)
            const mode = field.source.mode === 'pinned' ? '固定版本 ' + field.source.commit?.slice(0, 8)
              : field.source.mode === 'live' ? '实时跟随' : '手动刷新'
            return <div role="group" key={field.id} aria-label={from + ' · ' + label}>
              <strong>{from} · {mode}</strong>
              <p>旧稿 · {label}　{excerpt(paragraph, field.start, field.value)}</p>
              {issue && <p>{issue}</p>}
              {!!candidates.length && <label>
                <input type="radio" name={key + field.id} checked={!selected} onChange={() => select(field.id)} />
                保留现状
              </label>}
              {candidates.map(candidate => {
                const { paragraphId, text, start, conflict } = candidate
                const taken = choices.some(other => other.id !== field.id && other.paragraphId === paragraphId
                  && other.start < start + text.length && start < other.start + other.text.length)
                return <label key={paragraphId + ':' + start}>
                  <input type="radio" name={key + field.id} disabled={taken}
                    checked={selected?.paragraphId === paragraphId && selected.start === start}
                    onChange={() => select(field.id, candidate)} />
                  <span>{candidate.label}　{excerpt(paragraphs.get(paragraphId) ?? '', start, text)}
                    <small>{taken ? '与另一项的选中位置重叠。' : candidate.reason}</small>
                    {conflict && <small className="office-field-recovery__conflict">这里的文字已变。补回后保留手改，此处暂不更新。</small>}
                  </span>
                </label>
              })}
            </div>
          })}
        </div>}
        {!!preview.missing.length && <p>当前文字不会改变。确认后请保存演示文稿。</p>}
      </>}
    </fieldset>
    <DismissibleError message={error} />
    <footer>
      <button type="button" disabled={busy} onClick={back}>返回</button>
      <button type="button" disabled={busy || disabled || !baseline || !preview || !choices.length}
        onClick={() => { if (baseline && preview) void run({ action: 'recover', ...baseline, version: preview.version, choices }) }}>
        {choices.length ? '补回 ' + choices.length + ' 处关联' : '补回所选关联'}
      </button>
    </footer>
  </section>
}
