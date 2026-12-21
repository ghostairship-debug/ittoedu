import path from 'node:path'
import { lstat, realpath, symlink } from 'node:fs/promises'

/** Scratch launches live outside the repository. Both dynamic import() and
 * createRequire(__filename) must see the repository's installed packages. */
export async function prepareObservationElectron(directory: string) {
  const packages = path.join(directory, 'node_modules')
  if (!await lstat(packages).catch(() => null))
    await symlink(await realpath(path.resolve('node_modules')), packages, 'junction')
}

export const observationElectronBuild = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  logLevel: 'silent',
  banner: { js: `
    process.on('uncaughtException', error => { console.error(error); process.exit(1) });
    process.on('unhandledRejection', error => { console.error(error); process.exit(1) });
  ` },
} as const
