import { z } from 'zod'

// The preview reports the painted object's address and geometry. Only the
// editor resolves an address to coordinates in the current source.
const n = z.number().finite()
export const canvasBoxSchema = z.object({
  file: z.int().nonnegative(), group: z.int().nonnegative(), row: z.int().nonnegative(),
  x: n, y: n, w: n.positive(), h: n.positive(), matrix: z.tuple([n,n,n,n,n,n]),
  origin: z.tuple([n,n]).optional(),
})
export type CanvasBox = z.infer<typeof canvasBoxSchema>
