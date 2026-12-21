import { readFile } from 'node:fs/promises'

/** A real variable WOFF2 face with Latin glyphs, used under an author-defined alias. */
export const lessonFont = () => readFile('node_modules/@fontsource-variable/noto-sans-sc/files/noto-sans-sc-latin-wght-normal.woff2')
