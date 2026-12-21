import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { parseProjectDocuments, projectDocumentSchemas, type ProjectData } from './guolingProject'
import { assertSourcePath } from './projectPaths'

/** Import a caller-authorized standard source directory. A GLX driver can instead
 * feed parseProjectDocuments directly from its already authorized session. */
export function readProjectDirectory(directory: string): ProjectData {
  if (lstatSync(directory).isSymbolicLink()) throw new Error('unsafe-project-directory')
  const root = realpathSync.native(directory)
  const files: ProjectData['files'] = Object.create(null)
  const documents: Record<string, string> = {}
  function inspect(relative: string) {
    const path = join(root, relative)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || realpathSync.native(path) !== path) throw new Error('unsafe-link: ' + relative)
    return stat
  }
  function read(relative: string, stat: ReturnType<typeof inspect>) {
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('unsafe-file: ' + relative)
    const fd = openSync(join(root, relative), 'r')
    try {
      const actual = fstatSync(fd)
      if (stat.dev !== actual.dev || stat.ino !== actual.ino || actual.nlink !== 1) throw new Error('source-changed: ' + relative)
      return readFileSync(fd)
    } finally { closeSync(fd) }
  }
  if (!inspect('.guoling').isDirectory()) throw new Error('missing-project-directory')
  for (const name of Object.keys(projectDocumentSchemas)) {
    const path = '.guoling/' + name + '.json'
    documents[path] = new TextDecoder('utf-8', { fatal: true }).decode(read(path, inspect(path)))
  }
  const { media } = projectDocumentSchemas.manifest.parse(JSON.parse(documents['.guoling/manifest.json']))
  const handles = new Set(media)
  function visit(dir: string) {
    for (const name of readdirSync(join(root, dir))) {
      const path = dir ? dir + '/' + name : name
      if (path === '.guoling') continue
      assertSourcePath(path)
      const stat = inspect(path)
      if (stat.isDirectory()) visit(path)
      else if (!handles.has(path)) {
        const bytes = read(path, stat)
        files[path] = /\.(?:html?|[cm]?js|css|json|csv|svg|vtt|txt)$/i.test(path)
          ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) : bytes
      }
    }
  }
  visit('')
  return parseProjectDocuments(documents, files)
}
