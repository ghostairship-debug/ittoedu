/** Shared by the canvas and the reader. Keep this function standalone for the inline reader script. */
export function glxViewProjection(target: { x: number; y: number; w: number; h: number }, size: { w: number; h: number },
  cameraRotation = 0, zoom = Math.min(size.w / target.w, size.h / target.h), pan = { x: 0, y: 0 }) {
  const rotation = -(cameraRotation % 360) || 0
  const radians = rotation * Math.PI / 180
  const cos = Math.cos(radians), sin = Math.sin(radians)
  const x = (target.x + target.w / 2) * zoom, y = (target.y + target.h / 2) * zoom
  const left = size.w / 2 + pan.x - x * cos + y * sin
  const top = size.h / 2 + pan.y - x * sin - y * cos
  const transform = 'translate(' + left + 'px, ' + top + 'px) ' +
    (rotation ? 'rotate(' + rotation + 'deg) ' : '') + 'scale(' + zoom + ')'
  return { left, top, zoom, rotation, transform }
}
