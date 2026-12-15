export interface GlbNode {
  node: number
  name: string
  translation: [number, number, number]
  reason?: string
}

export interface GlbViewport {
  load(bytes: Uint8Array): Promise<void>
  select(node: number | null): void
  focus(): void
  reset(): void
  setPlane(plane: 'view' | 'horizontal'): void
  setEnabled(enabled: boolean): void
  dispose(): void
}

export function createGlbViewport(canvas: HTMLCanvasElement, callbacks: {
  onNodes(nodes: GlbNode[]): void
  onSelect(node: GlbNode | null): void
  onMove(node: number, translation: [number, number, number]): void
  onGesture?(active: boolean): void
  onIssue(message: string): void
}): GlbViewport
