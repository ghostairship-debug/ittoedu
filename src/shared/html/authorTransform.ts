import { composeMatrices, frameToSpaceMatrix, invertMatrix, matrixAroundPoint, multiplyMatrices, rotationMatrix,
  scaleMatrix, transformPoint, translationMatrix, type AffineMatrix, type GeometryPoint } from '../affineGeometry'
import type { HtmlFrame, ComponentAuthorGeometry, ComponentAuthorGeometryObservation, ComponentAuthorRecord } from './preview/contracts'

export type FreeResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
type Mode = 'drag' | 'resize' | 'rotate'

function handlePoints(handle: FreeResizeHandle, width: number, height: number) {
  const x = handle.includes('w') ? 0 : handle.includes('e') ? width : width / 2
  const y = handle.includes('n') ? 0 : handle.includes('s') ? height : height / 2
  return { moving: { x, y }, anchor: { x: width - x, y: height - y }, xAxis: /[we]/.test(handle), yAxis: /[ns]/.test(handle) }
}
export function resizeFactors(handle: FreeResizeHandle, width: number, height: number, start: GeometryPoint, end: GeometryPoint, proportional: boolean) {
  const { moving, anchor, xAxis, yAxis } = handlePoints(handle, width, height)
  let x = xAxis ? 1 + (end.x - start.x) / (moving.x - anchor.x) : 1
  let y = yAxis ? 1 + (end.y - start.y) / (moving.y - anchor.y) : 1
  if (proportional) {
    const factor = xAxis && yAxis ? (Math.abs(x - 1) >= Math.abs(y - 1) ? x : y) : xAxis ? x : y
    x = factor; y = factor
  }
  // Crossing the fixed anchor is a reflection. Keep the invertible frame through the exact zero crossing.
  const nonzero = (value: number) => Math.abs(value) < 0.001 ? (value < 0 ? -0.001 : 0.001) : value
  return { x: nonzero(x), y: nonzero(y), anchor }
}

/** A single object has its own transform and can have a different visual pivot. */
export function transformSingleFrame(original: HtmlFrame, frame: HtmlFrame, parentToSurface: AffineMatrix,
  initial: GeometryPoint, current: GeometryPoint, shift: boolean | undefined, options: {
    mode: Mode; handle?: FreeResizeHandle; resizeMode?: "scale" | "box" | "viewport"; preserveAspectRatio?: boolean
    allowReflection?: boolean; minimumBoxSize?: { width: number; height: number }
  }): HtmlFrame {
  if (options.mode === 'resize') {
    const inverse = invertMatrix(frameToSpaceMatrix(frame, parentToSurface))
    const factors = resizeFactors(options.handle!, frame.width, frame.height, transformPoint(inverse, initial), transformPoint(inverse, current), Boolean(shift || options.preserveAspectRatio))
    if (options.allowReflection === false) { factors.x = Math.max(.001, factors.x); factors.y = Math.max(.001, factors.y) }
    // Size a single embedded page like its width/height fields. Shift
    // retains proportional visual scaling of its existing viewport.
    const sizing = options.resizeMode
    if (sizing === 'box' || sizing === 'viewport' && !shift) {
      const x = Math.max((options.minimumBoxSize?.width ?? 1) / frame.width, factors.x), y = Math.max((options.minimumBoxSize?.height ?? 1) / frame.height, factors.y)
      return {
        width: frame.width * x, height: frame.height * y,
        transform: [...multiplyMatrices(frame.transform, translationMatrix(factors.anchor.x * (1 - x), factors.anchor.y * (1 - y)))],
      }
    }
    return { ...original, transform: [...composeMatrices(frame.transform, matrixAroundPoint(scaleMatrix(factors.x, factors.y), factors.anchor), invertMatrix(frame.transform), original.transform)] }
  }
  const inverse = invertMatrix(parentToSurface)
  const center = transformPoint(frame.transform, { x: frame.width / 2, y: frame.height / 2 })
  const a = transformPoint(inverse, initial), b = transformPoint(inverse, current)
  let radians = Math.atan2(b.y - center.y, b.x - center.x) - Math.atan2(a.y - center.y, a.x - center.x)
  if (shift) radians = Math.round(radians / (Math.PI / 12)) * Math.PI / 12
  return { ...original, transform: [...multiplyMatrices(matrixAroundPoint(rotationMatrix(radians), center), original.transform)] }
}

/** Convert a frozen parent-local observation back to author increments, excluding every host/runtime matrix. */
export function authorSpotGeometryFromFrame(observation: ComponentAuthorGeometryObservation, next: HtmlFrame,
  mode: Mode, kind: ComponentAuthorRecord['kind']): ComponentAuthorGeometry {
  const { frame: start, author, boxInsets } = observation
  const result: ComponentAuthorGeometry = {}
  const changed = (a: number, b: number) => Math.abs(a - b) > 0.000001
  if (changed(start.transform[4], next.transform[4])) result.translateX = (author.translateX ?? 0) + next.transform[4] - start.transform[4]
  if (changed(start.transform[5], next.transform[5])) result.translateY = (author.translateY ?? 0) + next.transform[5] - start.transform[5]
  if (mode === 'resize' && kind === 'text' && observation.resizeMode !== 'scale') {
    if (changed(start.width, next.width)) result.width = Math.max(1, next.width - boxInsets.width)
    if (changed(start.height, next.height)) result.height = Math.max(1, next.height - boxInsets.height)
  } else if (mode === 'resize') {
    const factor = (column: 0 | 2) => (next.transform[column] * start.transform[column] + next.transform[column + 1] * start.transform[column + 1])
      / (start.transform[column] ** 2 + start.transform[column + 1] ** 2)
    const x = factor(0), y = factor(2)
    if (changed(x, 1)) result.scaleX = (author.scaleX ?? 1) * x
    if (changed(y, 1)) result.scaleY = (author.scaleY ?? author.scaleX ?? 1) * y
  } else if (mode === 'rotate') {
    const angle = Math.atan2(next.transform[1], next.transform[0]) - Math.atan2(start.transform[1], start.transform[0])
    if (changed(angle, 0)) result.rotation = (author.rotation ?? 0) + Math.atan2(Math.sin(angle), Math.cos(angle)) * 180 / Math.PI
  }
  if (observation.sourceOffset) {
    const source = observation.sourceOffset, after = { ...author, ...result }
    const matrix = (geometry: ComponentAuthorGeometry) => multiplyMatrices(rotationMatrix((geometry.rotation ?? 0) * Math.PI / 180),
      scaleMatrix(geometry.scaleX ?? 1, geometry.scaleY ?? geometry.scaleX ?? 1))
    const beforeSource = transformPoint(matrix(author), source.current)
    const nextSource = transformPoint(matrix(after), { x: source.current.x + (next.width - start.width) * source.widthDelta.x + (next.height - start.height) * source.heightDelta.x,
      y: source.current.y + (next.width - start.width) * source.widthDelta.y + (next.height - start.height) * source.heightDelta.y })
    const x = next.transform[4] - start.transform[4] - (nextSource.x - beforeSource.x)
    const y = next.transform[5] - start.transform[5] - (nextSource.y - beforeSource.y)
    if (changed(x, 0)) result.translateX = (author.translateX ?? 0) + x
    else delete result.translateX
    if (changed(y, 0)) result.translateY = (author.translateY ?? 0) + y
    else delete result.translateY
  }
  // Convert deltas only after undoing the host and original pivot transforms.
  // The frozen observation keeps the same coordinate basis throughout a drag.
  const anchor = observation.control ?? observation.textBlock
  if (anchor && Object.keys(result).length) {
    if (observation.control) result.control = true
    else result.textBlock = true
    const { width, height } = anchor
    if (width && result.translateX !== undefined) {
      result.fractionX = (author.fractionX ?? 0) + (result.translateX - (author.translateX ?? 0)) / width
      delete result.translateX
    }
    if (height && result.translateY !== undefined) {
      result.fractionY = (author.fractionY ?? 0) + (result.translateY - (author.translateY ?? 0)) / height
      delete result.translateY
    }
  }
  return result
}


/** Freeze the observed local frame for the full gesture. Neither pointer coordinates nor
 * the preview zoom are part of the resulting source edit. */
export class LocalAuthorTransformGesture {
  readonly mode: Mode
  private readonly kind: ComponentAuthorRecord['kind']
  private readonly observation: ComponentAuthorGeometryObservation
  private readonly toSurface: AffineMatrix
  private readonly parentToSurface: AffineMatrix
  private readonly initial: GeometryPoint
  private readonly handle?: FreeResizeHandle
  constructor(start: { geometry: ComponentAuthorGeometryObservation; kind: ComponentAuthorRecord['kind']; mode: Mode; handle?: FreeResizeHandle;
    rootToSurface: AffineMatrix; surfaceToPointer: AffineMatrix; pointer: GeometryPoint }) {
    if (start.mode === 'resize' && !start.handle) throw new Error('缺少缩放手柄')
    this.observation = structuredClone(start.geometry)
    this.mode = start.mode
    this.kind = start.kind
    this.handle = start.handle
    this.toSurface = invertMatrix(start.surfaceToPointer)
    this.parentToSurface = multiplyMatrices(start.rootToSurface, this.observation.parentToInstance)
    this.initial = transformPoint(this.toSurface, start.pointer)
  }
  update(pointer: GeometryPoint, modifiers: { shift?: boolean; alt?: boolean } = {}, surfaceToPointer?: AffineMatrix) {
    const current = transformPoint(surfaceToPointer ? invertMatrix(surfaceToPointer) : this.toSurface, pointer)
    const { frame: original, boxInsets } = this.observation
    let frame: HtmlFrame
    if (this.mode === 'drag') {
      let dx = current.x - this.initial.x, dy = current.y - this.initial.y
      if (modifiers.shift) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0
        else dx = 0
      }
      frame = { ...original, transform: [...composeMatrices(invertMatrix(this.parentToSurface), translationMatrix(dx, dy),
        this.parentToSurface, original.transform)] }
    } else {
      const scale = this.kind === 'image' || this.observation.resizeMode === 'scale'
      frame = transformSingleFrame(original, original, this.parentToSurface, this.initial, current, modifiers.shift, {
        mode: this.mode, handle: this.handle, allowReflection: false, resizeMode: scale ? 'scale' : 'box', preserveAspectRatio: scale,
        minimumBoxSize: { width: boxInsets.width + 1, height: boxInsets.height + 1 },
      })
    }
    return { frame, geometry: authorSpotGeometryFromFrame(this.observation, frame, this.mode, this.kind), guides: [] }
  }
}
