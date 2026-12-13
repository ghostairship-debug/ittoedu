import { z } from 'zod'

/** Direct formatting only. Missing values keep the original OOXML properties. */
export const docxTextStyleSchema = z.object({
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strike: z.boolean().optional(),
  fontFamily: z.string().trim().min(1).max(128).optional(),
  fontSize: z.number().min(1).max(400).optional(),
  color: z.string().regex(/^(?:[0-9A-Fa-f]{6}|auto)$/).optional(),
  highlight: z.enum(['none', 'yellow', 'green', 'cyan', 'magenta', 'blue', 'red', 'darkBlue', 'darkCyan', 'darkGreen', 'darkMagenta', 'darkRed', 'darkYellow', 'darkGray', 'lightGray', 'black', 'white']).optional(),
  verticalAlign: z.enum(['baseline', 'superscript', 'subscript']).optional(),
})
export type DocxTextStyle = z.infer<typeof docxTextStyleSchema>

export const docxParagraphStyleSchema = docxTextStyleSchema.extend({
  alignment: z.enum(['left', 'center', 'right', 'both']).optional(),
  heading: z.enum(['Normal', 'Title', 'Heading1', 'Heading2', 'Heading3']).optional(),
  indentLeft: z.number().min(0).max(1440).optional(),
  indentRight: z.number().min(0).max(1440).optional(),
  firstLineIndent: z.number().min(-1440).max(1440).optional(),
  spaceBefore: z.number().min(0).max(1584).optional(),
  spaceAfter: z.number().min(0).max(1584).optional(),
  lineSpacing: z.number().min(0.5).max(10).optional(),
  keepNext: z.boolean().optional(),
  pageBreakBefore: z.boolean().optional(),
  list: z.enum(['none', 'bullet', 'decimal']).optional(),
  listLevel: z.number().int().min(0).max(8).optional(),
})
export type DocxParagraphStyle = z.infer<typeof docxParagraphStyleSchema>

/** w:lvlRestart names a one-based parent level. Zero keeps numbering continuous. */
export type DocxListNumbering = { numId: string; level: number; start: number; restartAfter?: number }

export function createDocxListCounter() {
  const lists = new Map<string, Map<number, { next: number; restartAfter?: number }>>()
  return ({ numId, level, start, restartAfter }: DocxListNumbering, ordered: boolean) => {
    let levels = lists.get(numId)
    if (!levels) lists.set(numId, levels = new Map())
    // A bullet can also restart its numbered children. Without a declared
    // restart level, retain the existing reset on any shallower item.
    for (const [depth, child] of levels) {
      if (depth > level && (child.restartAfter === undefined || child.restartAfter === level + 1)) levels.delete(depth)
    }
    const ordinal = levels.get(level)?.next ?? start
    if (ordered) levels.set(level, { next: ordinal + 1, restartAfter })
    return ordinal
  }
}

export const docxTextStyleKeys = ['bold', 'italic', 'underline', 'strike', 'fontFamily', 'fontSize', 'color', 'highlight', 'verticalAlign'] as const
export const docxParagraphPropertyKeys = ['alignment', 'heading', 'indentLeft', 'indentRight', 'firstLineIndent', 'spaceBefore', 'spaceAfter', 'lineSpacing', 'keepNext', 'pageBreakBefore', 'list', 'listLevel'] as const
