import { describe, expect, it, vi } from 'vitest'
import { MediaCapabilityService, type MediaJobAdapter } from '../../src/main/workbench/media/MediaCapabilityService'

describe('M29 media capability boundary', () => {
  it('reports all three kinds unconfigured without a verified connection and never creates work', async () => {
    const submit = vi.fn()
    const service = new MediaCapabilityService([{ kind: 'speech', submit, cancelRun: vi.fn() }])
    service.beginRun('run', { writable: true })
    expect(await service.discover('run')).toEqual([
      { kind: 'speech', engine: 'local', status: 'not-configured', reason: expect.any(String) },
      { kind: 'speech', engine: 'remote', status: 'not-configured', reason: expect.any(String) },
      { kind: 'video', status: 'not-configured', reason: expect.any(String) },
      { kind: 'music', status: 'not-configured', reason: expect.any(String) },
    ])
    for (const kind of ['speech', 'video', 'music'] as const) {
      expect((await service.start('run', { kind, prompt: 'A sample' })).status).toBe('not-configured')
    }
    expect(submit).not.toHaveBeenCalled()
  })

  it('loads local voices once on demand and never dispatches after a stop during discovery', async () => {
    const submit = vi.fn()
    const service = new MediaCapabilityService([{ kind: 'speech', submit, cancelRun: vi.fn() }])
    const capability = { kind: 'speech' as const, route: 'windows-local' as const, billing: 'local' as const, verified: true as const,
      model: 'Windows.SystemSpeech' as const, speech: { voices: ['fixture'], defaultVoice: 'fixture', formats: ['wav' as const], defaultFormat: 'wav' as const } }
    let finish!: () => void
    const voices = new Promise<void>(resolve => { finish = resolve })
    const loadLocalSpeech = vi.fn(async () => { await voices; return { capability } })
    service.beginRun('writer', { writable: true, loadLocalSpeech })
    expect((await service.start('writer', { kind: 'speech', engine: 'remote', prompt: 'Hi' })).status).toBe('not-configured')
    expect(loadLocalSpeech).not.toHaveBeenCalled()
    const first = service.start('writer', { kind: 'speech', prompt: 'First' })
    const second = service.start('writer', { kind: 'speech', engine: 'local', prompt: 'Second' })
    expect(loadLocalSpeech).toHaveBeenCalledOnce()
    await service.stopRun('writer')
    finish()
    for (const pending of [first, second]) expect(await pending).toMatchObject({ status: 'rejected', reason: '任务已停止' })
    expect(submit).not.toHaveBeenCalled()
  })

  it('retains the frozen remote engine when local voice discovery is unavailable', async () => {
    const service = new MediaCapabilityService([{ kind: 'speech', submit: vi.fn(), cancelRun: vi.fn() }])
    const loadLocalSpeech = vi.fn(async () => ({ reason: 'No local voices' }))
    service.beginRun('author', { writable: true, loadLocalSpeech, capabilities: [{ kind: 'speech', connectionId: 'connection',
      connectionRevision: 1, model: 'remote', verified: true, billing: 'metered',
      speech: { voices: ['fixture'], defaultVoice: 'fixture', formats: ['wav'], defaultFormat: 'wav' } }] })
    expect(loadLocalSpeech).not.toHaveBeenCalled()
    expect(await service.discover('author')).toMatchObject([
      { engine: 'local', status: 'not-configured', reason: 'No local voices' },
      { engine: 'remote', status: 'available', model: 'remote' },
      { kind: 'video' }, { kind: 'music' },
    ])
    expect(await service.start('author', { kind: 'speech', prompt: 'Hi' })).toMatchObject({ status: 'not-configured', reason: 'No local voices' })
    expect(loadLocalSpeech).toHaveBeenCalledOnce()
  })

  it('rejects invalid parameters and read-only or stopped tasks before provider submission', async () => {
    const adapter: MediaJobAdapter = { kind: 'speech', submit: vi.fn().mockResolvedValue({ jobId: 'job', status: 'submitted' }), cancelRun: vi.fn().mockResolvedValue(undefined) }
    const capability = { kind: 'speech' as const, connectionId: 'connection', connectionRevision: 1, model: 'verified-speech', verified: true, billing: 'unknown' as const,
      speech: { voices: ['fixture-voice'], defaultVoice: 'fixture-voice', formats: ['wav' as const], defaultFormat: 'wav' as const } }
    const service = new MediaCapabilityService([adapter])
    service.beginRun('read-only', { writable: false, capabilities: [capability] })
    expect((await service.start('read-only', { kind: 'speech', prompt: 'Hi' })).status).toBe('rejected')
    service.beginRun('write', { writable: true, capabilities: [capability] })
    expect((await service.start('write', { kind: 'speech', prompt: 'Hi', durationSeconds: -1 })).status).toBe('rejected')
    await service.stopRun('write')
    expect((await service.start('write', { kind: 'speech', prompt: 'Hi' })).status).toBe('rejected')
    expect(adapter.submit).not.toHaveBeenCalled()
  })

  it('does not expose a late provider receipt as an actionable resource after Stop', async () => {
    let finish!: (value: { jobId: string; status: 'ready' }) => void
    const adapter: MediaJobAdapter = { kind: 'speech', submit: () => new Promise(resolve => { finish = resolve }), cancelRun: vi.fn().mockResolvedValue(undefined) }
    const service = new MediaCapabilityService([adapter])
    service.beginRun('run', { writable: true, capabilities: [{ kind: 'speech', connectionId: 'connection', connectionRevision: 1,
      model: 'verified-speech', verified: true, billing: 'unknown',
      speech: { voices: ['fixture-voice'], defaultVoice: 'fixture-voice', formats: ['wav'], defaultFormat: 'wav' } }] })
    const pending = service.start('run', { kind: 'speech', engine: 'remote', prompt: 'Hi' })
    await service.stopRun('run')
    finish({ jobId: 'late-job', status: 'ready' })
    expect(await pending).toMatchObject({ status: 'unknown', kind: 'speech' })
  })
})
