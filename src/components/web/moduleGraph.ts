import * as graph from '../../shared/html/modules/moduleGraph'
import type { ComponentCompilationDiagnostic, ComponentCompilationInput, ComponentCompilationResult } from '../../core/components/compilation/types'
import type { ComponentInstance } from '../../shared/contracts/component-platform'
import type { WebData } from './data'

export * from '../../shared/html/modules/moduleGraph'

// Keep the host's full document and compiler types, including excess-property checks on literals.
// Each binding is the shared function itself.
export type WebRuntimeData = WebData & graph.WebRuntimeData
type Compile = (input: ComponentCompilationInput) => Promise<ComponentCompilationResult>
type Report = (message: string, severity: 'error' | 'warning', issue: ComponentCompilationDiagnostic) => void
type Prepared = NonNullable<ReturnType<typeof graph.webModuleCompilationInput>> & { input: ComponentCompilationInput }
export interface PublishedWebModuleCompilationPreparation extends graph.PublishedWebModuleCompilationPreparation {
  input: ComponentCompilationInput
}

export const webModuleCompilationInput: (data: WebData) => Prepared | undefined = graph.webModuleCompilationInput
export const publishedWebModuleCompilationInput: (data: WebRuntimeData, options?: Parameters<typeof graph.publishedWebModuleCompilationInput>[1]) =>
  PublishedWebModuleCompilationPreparation | undefined = graph.publishedWebModuleCompilationInput
export const publishedWebModuleDocumentPaths: (data: WebData) => string[] = graph.publishedWebModuleDocumentPaths
export const programScriptEntries: (data: WebData) => ReturnType<typeof graph.programScriptEntries> = graph.programScriptEntries
export const publishedWebImportOptionsOperation: (data: WebRuntimeData, documentPath?: string) => string = graph.publishedWebImportOptionsOperation
export const publishedWebRuntimeImportPreparation: (data: WebRuntimeData, documentPath?: string) =>
  graph.PublishedWebRuntimeImportPreparation | undefined = graph.publishedWebRuntimeImportPreparation
export const projectWebModuleGraph: (instance: ComponentInstance, compile: Compile, report?: Report) =>
  Promise<ComponentInstance> = graph.projectWebModuleGraph
export const projectPublishedWebRuntimeModules: (data: WebRuntimeData, compile: Compile, report?: Report) =>
  Promise<WebRuntimeData> = graph.projectPublishedWebRuntimeModules
export const projectPublishedWebInitialization: (code: string, prepared: PublishedWebModuleCompilationPreparation) =>
  string = graph.projectPublishedWebInitialization
