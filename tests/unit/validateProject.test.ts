// @vitest-environment node
import { expect, it } from 'vitest'
import { createGlxBytes, createGlxModel } from '../../src/core/drivers/GlxV2Driver'
import {
  courseProjectValidationExitCode,
  runValidateProjectCli,
  serializeCourseProjectValidationReport,
  validateCourseProjectArchiveBytes,
} from '../../scripts/validate-project'

const page = { id: 'start', title: '起始页', path: 'index.html', width: 1280, height: 720 }
const archive = (patch: Record<string, unknown> = {}) => createGlxBytes(createGlxModel({ title: '文稿验证', files: {
  'index.html': Buffer.from('<h1>第一页</h1>'),
  '.guoling/deck.json': Buffer.from(JSON.stringify({ pages: [{ ...page, ...patch }], toc: [{ pageIds: ['start'] }] })),
} }))

it('returns a machine-readable report for an openable GLX project', async () => {
  const bytes = await archive()
  const report = await validateCourseProjectArchiveBytes(bytes, '检查.glx')
  expect(JSON.parse(serializeCourseProjectValidationReport(report))).toMatchObject({
    reportVersion: 3, status: 'valid', schema: { valid: true, schemaVersion: 2 },
    project: { title: '文稿验证', revision: 0, entry: 'index.html', pageCount: 1, blockCount: 0, fileCount: 1 },
    summary: { canOpen: true, total: 0 }, fatal: null,
  })
  expect(courseProjectValidationExitCode(report)).toBe(0)
})

it('checks deck schema, actual source references and navigation in otherwise readable containers', async () => {
  const badWidth = await validateCourseProjectArchiveBytes(await archive({ width: 0 }), 'width.glx')
  expect(badWidth).toMatchObject({ status: 'invalid', summary: { canOpen: false },
    schema: { valid: false, issues: [{ path: ['deck', 'pages', 0, 'width'] }] } })
  for (const [patch, expected] of [
    [{ path: 'missing.html' }, 'missing.html'], [{ nextPageId: 'gone' }, 'gone'],
  ] as const) {
    const report = await validateCourseProjectArchiveBytes(await archive(patch), 'missing.glx')
    expect(report).toMatchObject({ status: 'invalid', summary: { canOpen: false },
      fatal: { code: 'invalid-project-content', message: expect.stringContaining(expected) } })
    expect(courseProjectValidationExitCode(report)).toBe(1)
  }
})

it('distinguishes unreadable input and rejects secrets on the command line', async () => {
  const report = await validateCourseProjectArchiveBytes(Uint8Array.of(1, 2, 3), 'broken.glx')
  expect(report).toMatchObject({ status: 'unreadable', project: null, summary: { canOpen: false } })
  expect(courseProjectValidationExitCode(report)).toBe(2)
  const out: string[] = []
  const code = await runValidateProjectCli(['--password', 'do-not-print-this', 'input.glx'], {
    stdout: line => out.push(line), stderr: line => out.push(line),
  })
  expect(code).toBe(2)
  expect(out.join('')).toContain('--password-stdin')
  expect(out.join('')).not.toContain('do-not-print-this')
})
