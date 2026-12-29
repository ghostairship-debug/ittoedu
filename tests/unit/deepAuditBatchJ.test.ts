// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ManagedBrowserMcpService } from '../../src/main/workbench/externalTools/ManagedBrowserMcpService';
import { WindowsSpeechSynthesizer } from '../../src/main/workbench/media/WindowsSpeechSynthesizer';

describe('Batch J fixes', () => {
  it('hashes pendingApproval with canonicalJson matching authorizeWrite for unsorted argument keys', async () => {
    const scratch = await mkdtemp(path.join(tmpdir(), 'guoling-batch-j-'));
    const service = new ManagedBrowserMcpService({
      scratchRoot: scratch,
      externalBackend: 'edge-mcp',
      approveExternalAction: async () => true,
    });
    try {
      await service.beginRun('r1', { permission: 'workspace-write', allowPublicNavigation: true });
      const invoke = vi.fn(async () => ({
        status: 'returned' as const, service: 'browser', tool: 'mcp.browser.browser_click', operationId: 'op-1',
        content: [], truncated: false,
      }));
      // Inject prepared fake client to check pendingApproval digest matches canonicalJson with unsorted keys.
      const run = service['runs'].get('r1')!;
      run.scratch = scratch;
      run.snapshotId = 'snap-1';
      run.prepared = Promise.resolve();
      run.client = {
        invoke: async (args: { runId: string; tool?: string; name: string; arguments: Record<string, unknown> }) => {
          const { createHash } = await import('node:crypto');
          const pending = run.pendingApproval!;
          const sorted = JSON.stringify(Object.fromEntries(Object.entries(args.arguments).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)));
          const canonicalDigest = createHash('sha256').update(sorted).digest('hex');
          expect(pending.digest).toBe(canonicalDigest);
          return invoke();
        },
        stopRun: async () => undefined,
        endRun: async () => undefined,
      } as never;

      const result = await service.invoke({
        runId: 'r1', operationId: 'op-1', name: 'mcp.browser.browser_click', snapshotId: 'snap-1',
        arguments: { target: 'e1', button: 'left' }, // 'target' > 'button' (unsorted!)
      });
      expect(result.status).toBe('returned');
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      await service.endRun('r1');
      await rm(scratch, { recursive: true, force: true });
    }
  });

  it('clears cached voice discovery promise after a transient rejection', async () => {
    const synth = new WindowsSpeechSynthesizer();
    const invoke = vi.spyOn(synth as unknown as { invoke: () => Promise<Record<string, unknown>> }, 'invoke')
      .mockRejectedValueOnce(new Error('transient speech error'))
      .mockResolvedValueOnce({ voices: [{ name: 'VoiceA', culture: 'zh-CN' }] });
    await expect(synth.voices()).rejects.toThrow('transient speech error');
    const voices = await synth.voices();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(voices).toEqual([{ name: 'VoiceA', culture: 'zh-CN' }]);
  });
});
