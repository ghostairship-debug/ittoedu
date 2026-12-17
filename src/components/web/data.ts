import { z } from 'zod'
import type { ComponentDefinition } from '../../shared/contracts/component-platform'
import { componentAuthorRecordsSchema } from '../../shared/contracts/component-platform/schema'
import { lightEditTextOverridesSchema } from '../../shared/contracts/runtime/lightEdit'
export { componentAuthorRecordSchema as webAuthoringRecordSchema, componentAuthorRecordsSchema as webAuthoringRecordsSchema } from '../../shared/contracts/component-platform/schema'

export const webDataSchema = z.object({ html: z.string(), css: z.string().optional(),
  /** Software-owned correspondence for a complete HTML lesson projected across slide roots. */
  lessonPages: z.object({
    entry: z.string(), pages: z.array(z.object({ pageId: z.string(), rootId: z.string() })),
    /** Explicit teacher choice. Existing lessons retain their authored sequence. */
    followCards: z.boolean().optional(),
  }).optional(),
  /** Persistent local author values; runtime bindings and mount generations are observations only. */
  authoringRecords: componentAuthorRecordsSchema.optional(),
  /** Explicit page-copy replacements, including text rendered by later program states. */
  textOverrides: lightEditTextOverridesSchema.optional(),
  /** Editable local ES-module source, keyed relative to the HTML document. */
  modules: z.record(z.string(), z.string()).optional(),
  resourceSources: z.array(z.object({ url: z.string().min(1), usage: z.enum(['image', 'media', 'stylesheet', 'font']) }).strict()).optional(),
  resourceBindings: z.record(z.string(), z.string().min(1)).optional() }).strict()
export type WebData = z.infer<typeof webDataSchema>
const webDataPresentation = { type: 'object', properties: {
  html: { type: 'string', title: 'HTML 内容' }, css: { type: 'string', title: '样式' },
  resourceBindings: { type: 'object', title: '资源引用' },
} }
export const WEB_DEFINITION: ComponentDefinition = { id: 'guoling.web', role: 'content', implementation: { kind: 'builtin', key: 'guoling.web' }, title: 'Web 内容', dataSchema: webDataPresentation }
export const HTML_PROGRAM_DEFINITION: ComponentDefinition = { id: 'guoling.html-program', role: 'mixed', implementation: { kind: 'builtin', key: 'guoling.html-program' }, title: 'HTML 程序', dataSchema: webDataPresentation }
