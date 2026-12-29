// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ComputeJobService } from '../../src/main/workbench/compute/ComputeJobService';

describe('Batch I: ComputeJobService Windows filename collision guard', () => {
  it.skipIf(process.platform !== 'win32')('rejects case-colliding input, output, and __main__.py names on Windows', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'guoling-batch-i-'));
    try {
      const service = new ComputeJobService({
        directory: dir,
        backend: {
          kind: 'native-python',
          availability: async () => ({ available: true }),
          start: async () => { throw new Error('must not start'); },
        },
      });
      await expect(service.start({
        jobId: 'j1', runId: 'r1', language: 'python', code: 'print(1)',
        inputs: [
          { name: 'data.csv', bytes: Uint8Array.of(1) },
          { name: 'DATA.CSV', bytes: Uint8Array.of(2) },
        ],
      })).rejects.toThrow('重名');
      await expect(service.start({
        jobId: 'j2', runId: 'r1', language: 'python', code: 'print(1)',
        outputNames: ['out.json', 'OUT.JSON'],
      })).rejects.toThrow('重名');
      await expect(service.start({
        jobId: 'j3', runId: 'r1', language: 'python', code: 'print(1)',
        inputs: [{ name: '__MAIN__.PY', bytes: Uint8Array.of(1) }],
      })).rejects.toThrow('重名');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
