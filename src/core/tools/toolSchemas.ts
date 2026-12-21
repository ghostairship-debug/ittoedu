import { z } from 'zod'
import { documentTextStyleSchema } from '../../shared/document/content'

export const textFormatInputSchema = z.object({
  target: z.string().min(1),
  style: documentTextStyleSchema,
}).strict()
