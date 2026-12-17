import { z } from 'zod'

export const embeddedWorkbookOriginSchema = z.strictObject({
  projectId: z.string().min(1), assetId: z.string().min(1), name: z.string().min(1),
})

// The XLSX editor and the saved position history use the same operations.
export const workbookStructureOperations = [
  z.object({ type: z.literal('sheetAdd'), name: z.string().min(1).max(31) }),
  z.object({ type: z.literal('sheetRename'), sheet: z.string(), name: z.string().min(1).max(31) }),
  z.object({ type: z.literal('sheetDelete'), sheet: z.string() }),
  z.object({ type: z.enum(['insertRows', 'deleteRows']), sheet: z.string(), index: z.number().int().min(1).max(1048576), count: z.number().int().min(1).max(20000) }),
  z.object({ type: z.enum(['insertColumns', 'deleteColumns']), sheet: z.string(), index: z.number().int().min(1).max(16384), count: z.number().int().min(1).max(16384) }),
] as const
export const workbookStructureSchema = z.union(workbookStructureOperations)
