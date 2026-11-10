import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const directory = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(directory, '../../..')
const artifact = 'output/workflow-reassessment-20261110/explicit-high-creation-5NjWVA/creation-I2iUUe/workspace/雨水去哪儿.html'
const oldPath = 'dist-electron/main/workbench/observation/HtmlActionPageScript.js'
const newPath = 'src/main/workbench/observation/HtmlActionPageScript.ts'
const expectedArtifactHash = '501c8214d2ebb3e3786bc9d3895758a2c3ad66c134a1992705e037c83f015eb5'
const expectedOldHash = '22963e767c89d69ff05f1ea6751bdf6528daad646d8b145c7d6217e9f6cb76ad'
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const [artifactBytes, oldBytes, newBytes] = await Promise.all([
  readFile(path.join(root, artifact)), readFile(path.join(root, oldPath)), readFile(path.join(root, newPath)),
])
assert.equal(hash(artifactBytes), expectedArtifactHash)
assert.equal(hash(oldBytes), expectedOldHash, 'Frozen build must still be the intended old module')
assert.equal(oldBytes.includes(Buffer.from('data-guoling-node-click')), false)
assert.equal(newBytes.includes(Buffer.from('data-guoling-node-click')), true)
await writeFile(path.join(directory, 'old-page-script.cjs'), oldBytes)
await writeFile(path.join(directory, 'new-page-script.ts'), newBytes)
const require = createRequire(import.meta.url)
const old = require(path.join(directory, 'old-page-script.cjs'))
const current = await import(pathToFileURL(path.join(directory, 'new-page-script.ts')).href)
const oldObserve = old.htmlActionScript({ type: 'observe' })
const newObserve = current.htmlActionScript({ type: 'observe' })
const oldOperation = old.htmlActionPageOperation.toString()
const newOperation = current.htmlActionPageOperation.toString()
await Promise.all([
  writeFile(path.join(directory, 'old-observe.js'), oldObserve),
  writeFile(path.join(directory, 'new-observe.js'), newObserve),
  writeFile(path.join(directory, 'old-page-operation.js'), oldOperation),
  writeFile(path.join(directory, 'new-page-operation.js'), newOperation),
])
const identity = {
  preparedAt: new Date().toISOString(), status: 'prepared-not-run', browserStarted: false, modelCalls: 0,
  artifact: { path: artifact, sha256: expectedArtifactHash, bytes: artifactBytes.length },
  old: { sourcePath: oldPath, frozenPath: 'old-page-script.cjs', moduleSha256: hash(oldBytes),
    observePath: 'old-observe.js', observeSha256: hash(oldObserve), operationPath: 'old-page-operation.js',
    operationSha256: hash(oldOperation), hasNativeClickMarker: false },
  current: { sourcePath: newPath, frozenPath: 'new-page-script.ts', sourceSha256: hash(newBytes),
    observePath: 'new-observe.js', observeSha256: hash(newObserve), operationPath: 'new-page-operation.js',
    operationSha256: hash(newOperation), hasNativeClickMarker: true,
    transpilation: 'Imported frozen exact TypeScript source by existing root tsx loader',
    serializationNameHelperNeeded: newOperation.includes('__name(') },
  chromeExecutable: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  producer: 'prepare.ts only imports pure page-script exports and writes snapshots; it does not evaluate browser operations.',
}
await writeFile(path.join(directory, 'scripts.identity.json'), JSON.stringify(identity, null, 2) + '\n')
console.log(JSON.stringify(identity))
