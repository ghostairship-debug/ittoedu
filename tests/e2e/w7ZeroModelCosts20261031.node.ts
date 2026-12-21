/** Explicit Node/tsx entry. Reads an optional archive and writes measurements, never author content. */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { collectZeroModelPayloadCosts, type ModulePayloadInput } from '../helpers/w7PayloadCost'

export async function writeW7ZeroModelCosts({ out, ...input }: ModulePayloadInput & { out: string }) {
  if (!path.isAbsolute(out)) throw new Error('Zero-model report output must be an explicit absolute path')
  const report = await collectZeroModelPayloadCosts(input)
  await fs.mkdir(path.dirname(out), { recursive: true })
  // Never replace an existing manuscript, including through a symlink or hard link.
  await fs.writeFile(out, JSON.stringify(report, null, 2), { flag: 'wx' })
  return report
}
