// @vitest-environment node
import { copyFile, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { expect, it, vi } from 'vitest'
import { DocumentDeliveryOperationStore } from '../../src/main/workbench/delivery/DocumentDeliveryOperationStore'
import { DocumentDeliveryService } from '../../src/main/workbench/delivery/DocumentDeliveryService'
import { publicationIdentity } from '../../src/main/workbench/publishNewFile'
import { workbenchExportWriter } from '../../src/main/workbench/workbenchDeliveryAdapters'
import { glxOfficeSession } from '../helpers/glxOfficeSession'

vi.mock('../../src/main/workbench/delivery/GlxReaderCheck', () => ({
  checkGlxReader: async () => ({ errors: [], interactionsReady: true }),
}))

it.each(['html-offline', 'web-package'] as const)('keeps an identical copy restored while re-exporting %s', async format => {
  const { documentId, epoch, host, owner, root, session } = await glxOfficeSession({ 'index.html': '<body>Edition one</body>' })
  const zip = format === 'web-package', filename = join(root, zip ? 'reader.zip' : 'reader.html')
  const writer = { ...workbenchExportWriter }
  const operations = new DocumentDeliveryOperationStore(join(root, 'deliveries'))
  const service = new DocumentDeliveryService({
    documents: {
      read: () => owner.drain(), glxSession: () => owner, saveWithFact: host.saveWithFact.bind(host),
      withFileLease: (_id, work) => owner.withFileLease(lease => work(() => lease.read())),
    },
    operations, writer, authorize: async () => undefined,
    resolveSaveDestination: async () => undefined, resolveExportDestination: async () => filename,
  })
  const deliver = (operationId: string) => service.export({ documentId, epoch, revision: session.revision,
    destination: filename, format, runId: 'editions', operationId, requestDigest: operationId })
  const edit = async (edition: string) => {
    const draft = session.snapshot()
    draft.files['index.html'] = '<body>Edition ' + edition + '</body>'
    await session.commit(draft, session.revision)
  }
  const read = async () => {
    const data = await readFile(filename)
    return Buffer.from(zip ? unzipSync(data)['index.html']! : data).toString()
  }
  expect(await deliver('first')).toMatchObject({ status: 'written' })
  await edit('two')
  expect(await deliver('normal')).toMatchObject({ status: 'written' })
  expect(await read()).toContain('Edition two')

  const copy = join(root, 'restored')
  await copyFile(filename, copy)
  const restored = await publicationIdentity(copy)
  expect(restored).not.toBe(await publicationIdentity(filename))
  await edit('three')
  if (zip) {
    writer.writeStream = (file, chunks, ...args) => {
      async function* restoreDuringWrite() {
        let first = true
        for await (const chunk of chunks) {
          yield chunk
          if (first) { first = false; await rename(copy, file) }
        }
      }
      return workbenchExportWriter.writeStream(file, restoreDuringWrite(), ...args)
    }
  } else {
    writer.replaceExisting = async (file, ...args) => {
      await rename(copy, file)
      return workbenchExportWriter.replaceExisting(file, ...args)
    }
  }
  expect(await deliver('replaced')).toMatchObject({ status: 'rejected', destinationConflict: true })
  expect(await publicationIdentity(filename)).toBe(restored)
  expect(await read()).toContain('Edition two')
  expect(await operations.lookup('editions', 'replaced')).toMatchObject({ status: 'failed' })
}, 20000)
