import type { OfficePackage } from './officePackage'

export const tagPrefix = 'guoling:cell:'
export const pptxFieldExtension = 'urn:guoling:office:cell'

/** Avoid loading the field inspector for ordinary unlinked Office documents. */
export function hasOfficeFields(pkg: OfficePackage): boolean {
  return Object.entries(pkg.parts).some(([part, bytes]) => part.endsWith('.xml') &&
    (pkg.changed.has(part) || Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).includes(tagPrefix)))
}
