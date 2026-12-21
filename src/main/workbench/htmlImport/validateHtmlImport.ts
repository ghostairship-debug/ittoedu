import type { ExtractHtmlResourcesResult, ImportDiagnostic } from '../../../core/htmlImport/types'
import { remoteReferenceDiagnostic } from './remoteHtmlReferences'

export function validateHtmlImport(result: ExtractHtmlResourcesResult): ImportDiagnostic[] {
  return [...result.diagnostics, ...result.remoteReferences.map(remoteReferenceDiagnostic)]
}
