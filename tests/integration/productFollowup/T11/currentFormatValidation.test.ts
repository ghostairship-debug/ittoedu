// @vitest-environment node
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createGlxModel } from '../../../../src/core/drivers/GlxV2Driver'
import { DocumentHostService } from '../../../../src/main/workbench/DocumentHostService'
import { closeTestDocuments } from '../../../helpers/closeTestDocuments'

function validate(command: string, file: string, password?: string) {
  const npmCli = process.env.npm_execpath ?? path.resolve(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const args = [npmCli, 'run', '--silent', command, '--', ...(password === undefined ? [] : ['--password-stdin']), file]
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = execFile(process.execPath, args, { windowsHide: true, env: {
      ...process.env, npm_config_offline: 'true', npm_config_cache: path.join(path.dirname(file), 'npm-cache'),
      npm_config_update_notifier: 'false', npm_config_logs_max: '0',
    } }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') reject(error)
      else resolve({ exitCode: typeof error?.code === 'number' ? error.code : 0, stdout, stderr })
    })
    child.stdin?.end(password === undefined ? '' : password + '\r\n')
  })
}

it('validates Main-saved ordinary and password GLX files under both public commands without writing the input', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'T11-validator-'))
  const host = new DocumentHostService(path.join(directory, 'recovery'))
  try {
    const title = '课堂讨论', password = ' 带 空格的验证口令 '
    const model = createGlxModel({ title })
    const created = await host.createGlx(model)
    const plain = path.join(directory, '普通.glx'), protectedFile = path.join(directory, '口令.glx')
    await host.saveGlx(created.documentId, plain)
    await host.saveGlx(created.documentId, protectedFile, password)
    const preserved = await Promise.all([plain, protectedFile].map(file => fs.readFile(file)))
    for (const [command, file, secret] of [
      ['validate:project', plain, undefined], ['validate:course-project', protectedFile, password],
    ] as const) {
      const result = await validate(command, file, secret)
      expect(result.exitCode, result.stderr + result.stdout).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).not.toContain(password)
      expect(JSON.parse(result.stdout)).toMatchObject({ status: 'valid', schema: { valid: true, schemaVersion: 2 },
        project: { title, pageCount: 1 }, summary: { canOpen: true } })
    }
    for (const [secret, code] of [[undefined, 'passphrase-required'], ['wrong-secret', 'authentication-failed']] as const) {
      const result = await validate('validate:project', protectedFile, secret)
      expect(result.exitCode).toBe(2)
      expect(JSON.parse(result.stdout)).toMatchObject({ status: 'unreadable', project: null, fatal: { code } })
      expect(result.stderr + result.stdout).not.toContain('wrong-secret')
    }
    expect(await Promise.all([plain, protectedFile].map(file => fs.readFile(file)))).toEqual(preserved)
  } finally {
    await closeTestDocuments(host)
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}, 45_000)
