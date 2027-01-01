import { DismissibleError } from '../ui/DismissibleError'
import { KokoroInstaller } from './KokoroInstaller'
import { useCallback, useEffect, useState } from 'react'
import type { ExecutionSettingsView } from '../../shared/workbench/executionSettings'
import type { ExecutionSettingsAPI } from '../../shared/workbench/executionSettingsDesktop'
import { kokoroRoles, kokoroSpeed, localSpeechLanguages, speechGenerationSelectionSchema, type LocalSpeechInventory,
  type LocalSpeechPreview, type LocalSpeechSelection, type LocalSpeechSettingsAPI, type SpeechGenerationSelection } from '../../shared/workbench/speechSettings'

const blankSelection = (): SpeechGenerationSelection => ({ connectionId: '', model: '', voice: '', format: 'mp3',
  supportsInstructions: false, supportsSpeed: false })
const field = { display: 'grid', gap: 5, minWidth: 0 } as const

interface SpeechSettingsProps {
  settings: ExecutionSettingsView
  api: Pick<ExecutionSettingsAPI, 'read' | 'saveProfile'> & LocalSpeechSettingsAPI
  onSaved(value: ExecutionSettingsView): void
  disabled?: boolean
}

const languageNames = { 'zh-CN': '普通话', 'en-US': '美式英语', 'en-GB': '英式英语' }
const localDefault = (engine: string): LocalSpeechSelection =>
  engine === 'kokoro' ? { engine, role: '女1', speed: 1 } : { engine: 'windows' }

function CodexSoundSettings({ settings, api, onSaved, disabled }: SpeechSettingsProps) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const change = async (enabled: boolean) => {
    if (!api.setCodexSoundDefault) return
    setBusy(true); setError('')
    try {
      await api.setCodexSoundDefault(enabled)
      onSaved(await api.read())
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法更新 Codex Sound 配音设置。') }
    finally { setBusy(false) }
  }
  return <section aria-label="默认配音" className="settings-service">
    <h3>默认配音</h3>
    <label><input type="checkbox" checked={!!settings.codexSound} disabled={busy || disabled}
      onChange={event => void change(event.target.checked)} /> 新任务默认使用 Codex Sound 配音</label>
    <small>登录 ChatGPT 或本机 Codex 后默认启用 OpenAI Sound。配音通过本机 Codex 联网发送台词，使用订阅额度，需要本机 Codex 已登录。关闭后默认使用本机配音。</small>
    <DismissibleError message={error} onDismiss={() => setError('')} />
  </section>
}

function LocalSpeechSettings({ settings, api, onSaved, disabled }: SpeechSettingsProps) {
  const [inventory, setInventory] = useState<LocalSpeechInventory>()
  const [edit, setEdit] = useState<LocalSpeechSelection | null>()
  const [language, setLanguage] = useState<LocalSpeechPreview['language']>('zh-CN')
  const [preview, setPreview] = useState<{ voice: string; wavBase64: string }>()
  const [busy, setBusy] = useState<'preview' | 'save'>()
  const [error, setError] = useState(''), [status, setStatus] = useState('')
  useEffect(() => {
    let active = true
    api.localSpeechVoices?.().then(value => { if (active) setInventory(value) },
      () => { if (active) setError('无法读取本机声库，请重新打开设置后再试。') })
    return () => { active = false }
  }, [api.localSpeechVoices])
  const installed = useCallback((current: LocalSpeechInventory) => {
    setInventory(current)
    setStatus('Kokoro 已安装，可离线试听。')
  }, [])
  const saved = settings.profile.localSpeech
  const choice = edit === undefined ? saved : edit
  const draft = choice ?? localDefault(inventory?.defaultEngine ?? 'windows')
  const needsPack = draft.engine === 'kokoro' && !!inventory?.kokoro.reason
  const missingVoice = draft.engine === 'windows' && draft.voice && !inventory?.windows.voices.some(v => v.name === draft.voice)
  const unavailable = inventory?.[draft.engine].reason || (missingVoice ? '已保存的 Windows 声音不可用，请重新选择。' : '')
  const change = (selection: LocalSpeechSelection | null) => {
    setEdit(selection); setPreview(undefined); setError(''); setStatus('')
  }
  const listen = async () => {
    if (!api.previewLocalSpeech) return
    setBusy('preview'); setError(''); setPreview(undefined)
    try { setPreview(await api.previewLocalSpeech({ selection: draft, language })) }
    catch (cause) { setError(cause instanceof Error ? cause.message : '本机试听失败，请检查声库。') }
    finally { setBusy(undefined) }
  }
  const save = async () => {
    setBusy('save'); setError(''); setStatus('')
    try {
      await api.saveProfile({ expectedRevision: settings.profile.revision, roles: settings.profile.roles, localSpeech: choice ?? null })
      onSaved(await api.read())
      setEdit(undefined); setStatus('本机配音已保存，新任务生效。')
    } catch (cause) { setError(cause instanceof Error ? cause.message : '本机配音设置未保存。') }
    finally { setBusy(undefined) }
  }
  return <section aria-label="本机配音" className="settings-service">
    <h3>本机配音</h3>
    {!inventory && !error && <small>正在读取本机声库…</small>}
    {inventory && <fieldset disabled={!!busy || disabled} style={{ display: 'grid', gap: 10, margin: 0, padding: 0, border: 0 }}>
      <div className="settings-service-fields">
        <label>本机声库<select aria-label="本机声库" value={choice?.engine ?? 'auto'}
          onChange={event => change(event.target.value === 'auto' ? null
            : event.target.value === saved?.engine ? saved : localDefault(event.target.value))}>
          <option value="auto">自动选择</option>
          <option value="windows" disabled={!!inventory.windows.reason}>Windows 系统语音{inventory.windows.reason && '（不可用）'}</option>
          <option value="kokoro" disabled={!!inventory.kokoro.reason && !api.kokoroInstallation}>
            Kokoro 1.0{inventory.kokoro.reason ? '（需安装）' : '（已安装）'}
          </option>
        </select></label>
        {choice && (draft.engine === 'kokoro' ? <>
          <label>默认角色<select aria-label="默认角色" value={draft.role}
            onChange={event => change({ ...draft, role: event.target.value as typeof draft.role })}>
            {kokoroRoles.map(role => <option key={role}>{role}</option>)}
          </select></label>
          <label>默认语速 · {draft.speed.toFixed(2)} 倍<input aria-label="默认语速" type="range" {...kokoroSpeed}
            step="0.05" value={draft.speed} style={{ accentColor: 'var(--accent)', width: '100%' }}
            onChange={event => change({ ...draft, speed: event.target.valueAsNumber })} /></label>
        </> : <label>系统声音<select aria-label="系统声音" value={draft.voice ?? ''} style={{ minWidth: 0 }}
          onChange={event => change(event.target.value ? { engine: 'windows', voice: event.target.value } : { engine: 'windows' })}>
          <option value="">按语言自动选择</option>
          {missingVoice && <option value={draft.voice} disabled>{draft.voice}（不可用）</option>}
          {inventory.windows.voices.map(v => <option key={v.name} value={v.name}>{v.name} · {v.culture}</option>)}
        </select></label>)}
      </div>
      {!choice ? <small>{settings.codexSound ? '使用 OpenAI Sound 时不会自动安装 Kokoro。' : ''}本机配音优先用 Kokoro 处理英语、分角色或指定语速的台词。完全访问任务在本机配音需要时可自动安装，其他权限请先在此安装。</small>
        : unavailable ? <small>{unavailable}</small> : <small>{draft.engine === 'kokoro'
        ? '同一编号在每种语言中都有对应音色。台词指定角色时优先使用指定角色。'
        : '台词指定语言时，优先使用该语言的系统声音。'} 本机合成 WAV，不调用语音 API。</small>}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        {draft.engine === 'kokoro' && !needsPack && <label>试听语言 <select aria-label="试听语言" value={language}
          onChange={event => { setLanguage(event.target.value as typeof language); setPreview(undefined); setError('') }}>
          {localSpeechLanguages.map(lang => <option key={lang} value={lang}>{languageNames[lang]}</option>)}
        </select></label>}
        <button type="button" disabled={!!unavailable} onClick={() => void listen()}>{busy === 'preview' ? '正在合成…' : '试听音色'}</button>
        <button type="button" className="primary-button" disabled={choice?.engine === 'windows' && !!unavailable} onClick={() => void save()}>保存本机配音</button>
        {draft.engine === 'windows' && !inventory.kokoro.reason && <button type="button"
          onClick={() => change(saved?.engine === 'kokoro' ? saved : localDefault('kokoro'))}>使用 Kokoro</button>}
        {status && <span role="status">{status}</span>}
      </div>
      {preview && <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <audio aria-label="本机试听录音" controls autoPlay style={{ height: 36, maxWidth: '100%' }}
          src={`data:audio/wav;base64,${preview.wavBase64}`} onError={() => setError('无法播放试听录音，请重新试听。')} />
        <small>{preview.voice}</small>
      </div>}
    </fieldset>}
    <DismissibleError message={error} onDismiss={() => setError('')} />
    {inventory?.kokoro.reason && (api.kokoroInstallation && api.localSpeechVoices
      ? <KokoroInstaller install={api.kokoroInstallation} voices={api.localSpeechVoices} onReady={installed} disabled={disabled} />
      : <details><summary>如何使用 Kokoro</summary>
        <small>已安装的可信语音包放在 %LOCALAPPDATA%\Guoling\voices\kokoro，或通过配套启动器加载。</small>
      </details>)}
  </section>
}

export function SpeechSettingsSection({ settings, api, onSaved, disabled = false }: SpeechSettingsProps) {
  const saved = settings.profile.speech
  const [enabled, setEnabled] = useState(Boolean(saved))
  const [draft, setDraft] = useState<SpeechGenerationSelection>(() => saved ?? blankSelection())
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [status, setStatus] = useState('')
  useEffect(() => {
    setEnabled(Boolean(saved)); setDraft(saved ?? blankSelection())
  }, [saved?.connectionId, saved?.model, saved?.voice, saved?.format, saved?.supportsInstructions, saved?.supportsSpeed])
  const connections = settings.connections.filter(item => !item.revoked && item.connection.auth.kind === 'api-key'
    && item.connection.protocol !== 'anthropic-messages')
  const selected = connections.find(item => item.connection.id === draft.connectionId)
  const save = async () => {
    setBusy(true); setError(''); setStatus('')
    try {
      let speech: SpeechGenerationSelection | null = null
      if (enabled) {
        const parsed = speechGenerationSelectionSchema.safeParse(draft)
        if (!parsed.success || !selected) throw new Error('请选择语音 API 连接，并填写模型、声音和文件格式。')
        speech = parsed.data
      }
      await api.saveProfile({ expectedRevision: settings.profile.revision, roles: settings.profile.roles, speech })
      onSaved(await api.read())
      setStatus(speech ? '语音 API 配置已保存，下次任务生效；尚未发起语音生成。' : '语音 API 已关闭，下次任务生效。')
    } catch (cause) { setError(cause instanceof Error ? cause.message : '语音配置未保存') }
    finally { setBusy(false) }
  }
  return <>
  {api.setCodexSoundDefault && <CodexSoundSettings settings={settings} api={api} onSaved={onSaved} disabled={disabled} />}
  {api.localSpeechVoices && api.previewLocalSpeech && <LocalSpeechSettings settings={settings} api={api} onSaved={onSaved} disabled={disabled} />}
  <section aria-label="语音 API（OpenAI兼容）" className="settings-service">
    <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>语音 API（OpenAI兼容）</h3>
    <fieldset disabled={busy || disabled} style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 10 }}>
      <label><input aria-label="启用语音 API" type="checkbox" checked={enabled} onChange={event => { setEnabled(event.target.checked); setStatus('') }} /> 启用语音 API</label>
      <small>默认未启用。请独立选择语音连接；模型角色和图片服务的选择不会启用此服务。</small>
      <div className="settings-service-fields">
        <label style={field}>语音 API 连接<select aria-label="语音 API 连接" value={draft.connectionId} disabled={!enabled}
          onChange={event => setDraft(current => ({ ...current, connectionId: event.target.value }))}>
          <option value="">未选择</option>
          {draft.connectionId && !selected && <option value={draft.connectionId} disabled>已保存连接不可用，请重新选择或关闭</option>}
          {connections.map(item => <option key={item.connection.id} value={item.connection.id}>
            {item.connection.provider} · {item.connection.accountId}{item.hasCredential ? '' : '（未接通 API Key）'}
          </option>)}
        </select></label>
        <label style={field}>语音模型<input aria-label="语音模型" value={draft.model} disabled={!enabled} placeholder="供应商的 Speech 模型 ID"
          onChange={event => setDraft(current => ({ ...current, model: event.target.value }))} /></label>
        <label style={field}>语音声音<input aria-label="语音声音" value={draft.voice} disabled={!enabled} placeholder="供应商的声音 ID"
          onChange={event => setDraft(current => ({ ...current, voice: event.target.value }))} /></label>
        <label style={field}>语音文件格式<select aria-label="语音文件格式" value={draft.format} disabled={!enabled}
          onChange={event => setDraft(current => ({ ...current, format: event.target.value as SpeechGenerationSelection['format'] }))}>
          <option value="mp3">MP3</option><option value="wav">WAV</option>
        </select></label>
      </div>
      <label><input aria-label="支持表演指令" type="checkbox" disabled={!enabled} checked={draft.supportsInstructions ?? false}
        onChange={event => setDraft(current => ({ ...current, supportsInstructions: event.target.checked }))} /> 所选服务支持表演指令</label>
      <label><input aria-label="支持语速" type="checkbox" disabled={!enabled} checked={draft.supportsSpeed ?? false}
        onChange={event => setDraft(current => ({ ...current, supportsSpeed: event.target.checked }))} /> 所选服务支持语速</label>
      <small>仅支持 OpenAI 兼容 Speech API 合同。请按所选服务填写模型和声音 ID，并明确其支持的选项；其他供应商的原生语音接口尚未接入。</small>
      <small>保存配置不发起请求，也不验证生成能力；实际生成按所选 API 连接计费。</small>
      {enabled && selected && <small>所选 API：{selected.connection.baseURL} · {selected.connection.accountId} · {selected.connection.billing.kind}。
        {!selected.hasCredential ? '尚未接通 API Key，生成时会提示缺少凭据。' : '凭据由既有安全存储管理。'}</small>}
      <button type="button" className="secondary-button" onClick={() => void save()} style={{ justifySelf: 'start' }}>保存语音设置</button>
      {status && <p role="status">{status}</p>}
    </fieldset>
    <DismissibleError message={error} onDismiss={() => setError('')} />
  </section>
  </>
}
