import { expect, type Page } from '@playwright/test'
import { committedFact } from '../../../src/core/tools/modelToolResult'
import './g20HostTools'

// Exercise the production gateway on the same live run before and after a path
// change. No provider or network request is necessary to apply the tool call.
export async function projectEditRun(page: Page, documentId: string) {
  const runId = 'project-file-relocation'
  const handle = await page.evaluate(({ documentId, runId }) => window.g20HostTool({
    kind: 'begin', runId, documentId, target: { kind: 'document' },
  }), { runId, documentId })
  expect(typeof handle).toBe('string')
  return async (oldText: string, newText: string) => {
    const result = await page.evaluate(({ runId, oldText, newText }) => window.g20HostTool({ kind: 'call', runId,
      call: { name: 'file.patch', input: { source: 'project', path: 'p0.html', oldText, newText } },
    }), { runId, oldText, newText })
    if (!result || typeof result === 'string' || result.kind === 'error') throw new Error(JSON.stringify(result))
    expect(committedFact('file.patch', result)).toMatchObject({ documentId, status: 'applied' })
    await page.evaluate(runId => window.g20HostTool({ kind: 'stop', runId }), runId)
  }
}
