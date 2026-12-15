import {
  Box3, Box3Helper, Color, DirectionalLight, GridHelper, HemisphereLight, LoadingManager,
  MOUSE, Matrix3, Matrix4, PerspectiveCamera, Plane, PMREMGenerator, Raycaster, Scene, Vector2,
  Vector3, WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

// GLTFLoader may share geometry, materials, and image sources between node instances.
function releaseModel(model) {
  if (!model) return
  const resources = new Set()
  const images = new Set()
  for (const scene of model.scenes) scene.traverse(object => {
    if (object.geometry) resources.add(object.geometry)
    if (object.skeleton) resources.add(object.skeleton)
    if (object.isInstancedMesh) resources.add(object)
    if (!object.material) return
    for (const material of [object.material].flat()) {
      if (resources.has(material)) continue
      resources.add(material)
      for (const value of Object.values(material)) if (value?.isTexture) {
        resources.add(value)
        if (value.image?.close) images.add(value.image)
      }
    }
  })
  for (const resource of resources) resource.dispose()
  for (const image of images) image.close()
}

// The editor owns just this GLB. Never resolve authored resource paths against
// the application origin. Embedded data uses blob URLs for the editor's CSP.
async function parseGlb(bytes) {
  const manager = new LoadingManager()
  let issue = ''
  const urls = []
  manager.onError = () => { issue ||= '部分内嵌贴图无法显示，原文件中的贴图会保留。' }
  manager.setURLModifier(url => {
    if (url.startsWith('blob:')) return url
    if (!/^data:/i.test(url)) {
      issue = '模型引用了外部文件。请将资源嵌入 GLB 后再打开。'
      throw new Error(issue)
    }
    const comma = url.indexOf(',')
    const type = url.slice(5, comma).split(';')[0]
    const value = url.slice(comma + 1)
    const data = /;base64$/i.test(url.slice(0, comma))
      ? Uint8Array.from(atob(value), c => c.charCodeAt(0))
      : decodeURIComponent(value)
    const src = URL.createObjectURL(new Blob([data], { type }))
    urls.push(src)
    return src
  })
  try {
    const model = await new GLTFLoader(manager).parseAsync(bytes.slice().buffer, '')
    return { model, issue }
  } finally {
    for (const url of urls) URL.revokeObjectURL(url)
  }
}

function sceneNodes(model) {
  const nodes = new Map()
  const { json, associations } = model.parser
  const animated = new Set()
  for (const animation of json.animations ?? []) for (const { target } of animation.channels) {
    if (target.path === 'translation') animated.add(target.node)
    const pointer = target.extensions?.KHR_animation_pointer?.pointer
    const match = pointer?.match(/^\/nodes\/(\d+)\/translation(?:\/|$)/)
    if (match) animated.add(Number(match[1]))
  }
  model.scene.traverse(object => {
    const index = associations.get(object)?.nodes
    if (index === undefined) return
    const raw = json.nodes[index]
    const reason = animated.has(index) ? '动画控制着这个节点的位置，请移动它的父级。'
      : raw.skin !== undefined ? '骨骼控制着这个节点的位置，请移动骨架或其父级。'
        : object.parent.matrixWorld.determinant() === 0 ? '父级缩放为零，无法换算位置。' : undefined
    nodes.set(index, {
      object, node: index, reason,
      name: raw.name || json.meshes?.[raw.mesh]?.name || `节点 ${index + 1}`,
    })
  })
  return nodes
}

function description(entry) {
  if (!entry) return null
  const { node, name, object, reason } = entry
  return { node, name, translation: object.position.toArray(), reason }
}

/** One viewport per tab. Rendering is demand-driven, including orbit and drag. */
export function createGlbViewport(canvas, callbacks) {
  const renderer = new WebGLRenderer({ canvas, antialias: true })
  const scene = new Scene()
  scene.background = new Color(0xe9eef3)
  const key = new DirectionalLight(0xfff8ec, 2.2)
  key.position.set(3, 5, 4)
  const grid = new GridHelper(1, 60, 0x8ca6bc, 0xafbfcf)
  grid.material.transparent = true
  grid.material.opacity = 0.43
  grid.material.depthWrite = false
  const outline = new Box3Helper(new Box3(), 0xf28028)
  outline.material.depthTest = false
  outline.material.transparent = true
  outline.renderOrder = 100
  outline.visible = false
  scene.add(key, new HemisphereLight(0xeaf3ff, 0x898d95, 1.7), grid, outline)
  const camera = new PerspectiveCamera(38, 1, 0.01, 100)
  const controls = new OrbitControls(camera, canvas)
  controls.mouseButtons.RIGHT = MOUSE.ROTATE
  controls.zoomToCursor = true
  const raycaster = new Raycaster()
  const pointer = new Vector2()
  let model, environment, selected, drag, frame, needsFit = true
  let nodes = new Map(), plane = 'view', enabled = true, closed = false, generation = 0
  const visible = () => !closed && !document.hidden && canvas.isConnected && canvas.clientWidth > 0 && canvas.clientHeight > 0

  function draw() {
    if (frame || !visible() || !model) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (visible() && model) renderer.render(scene, camera)
    })
  }
  controls.addEventListener('change', draw)

  function highlight() {
    outline.visible = Boolean(selected)
    if (selected) {
      const box = outline.box.setFromObject(selected.object)
      outline.visible = !box.isEmpty()
      if (outline.visible) box.expandByScalar(box.getSize(new Vector3()).length() * 0.012)
    }
    draw()
  }
  function select(node) {
    cancel()
    selected = nodes.get(node)
    callbacks.onSelect(description(selected))
    highlight()
  }
  function frameObject(object, reset) {
    if (!object) return
    const box = new Box3().setFromObject(object)
    if (box.isEmpty()) return
    const center = box.getCenter(new Vector3())
    const radius = box.getSize(new Vector3()).length() / 2 || 1
    const vertical = camera.fov * Math.PI / 360
    const angle = Math.min(vertical, Math.atan(Math.tan(vertical) * camera.aspect))
    const distance = 1.18 * radius / Math.sin(angle)
    const direction = reset ? new Vector3(0, 0.23, 1) : camera.position.clone().sub(controls.target)
    camera.position.copy(center).addScaledVector(direction.normalize(), distance)
    controls.target.copy(center)
    controls.minDistance = radius / 10000
    controls.maxDistance = 100 * distance
    camera.near = radius / 10000
    camera.far = 150 * distance
    camera.updateProjectionMatrix()
    if (reset) {
      grid.position.set(center.x, box.min.y - radius * 0.018, center.z)
      grid.scale.setScalar(radius * 9)
    }
    controls.update()
    draw()
  }
  function resize() {
    if (!visible()) { cancel(); return }
    const width = canvas.clientWidth, height = canvas.clientHeight
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    if (model && needsFit) {
      frameObject(model.scene, true)
      needsFit = false
    }
    draw()
  }

  function rayAt(event) {
    const rect = canvas.getBoundingClientRect()
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2)
    camera.updateMatrixWorld()
    raycaster.setFromCamera(pointer, camera)
    return raycaster.ray
  }
  function pick(event) {
    rayAt(event)
    const threshold = controls.getDistance() * 0.005
    raycaster.params.Points.threshold = raycaster.params.Line.threshold = threshold
    for (const hit of raycaster.intersectObject(model.scene)) {
      let object = hit.object
      const material = Array.isArray(object.material) ? object.material[hit.face?.materialIndex] : object.material
      if (material?.visible === false || material?.transparent && material.opacity === 0) continue
      let entry
      while (object && object !== model.scene) {
        if (!object.visible) { entry = undefined; break }
        const candidate = nodes.get(model.parser.associations.get(object)?.nodes)
        // An explicitly selected parent drags its whole group.
        if (candidate && (!entry || candidate === selected)) entry = candidate
        object = object.parent
      }
      if (entry) return { entry, point: hit.point }
    }
  }
  function start(event) {
    if (!enabled || !model || !visible() || event.defaultPrevented || event.button !== 0 || drag || !event.isPrimary) return
    const hit = pick(event)
    select(hit?.entry.node ?? null)
    if (!hit) return
    event.stopImmediatePropagation()
    event.preventDefault()
    if (selected.reason) return
    const object = selected.object
    const parentWorld = object.parent.matrixWorld
    const normal = plane === 'horizontal'
      ? new Vector3(0, 1, 0).applyNormalMatrix(new Matrix3().getNormalMatrix(parentWorld))
      : camera.getWorldDirection(new Vector3())
    if (Math.abs(normal.dot(raycaster.ray.direction)) < 1e-6) {
      callbacks.onIssue('视线与移动平面平行，请先旋转视角。')
      return
    }
    const inverse = new Matrix4().copy(parentWorld).invert()
    drag = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      object, from: object.position.clone(), inverse, grab: hit.point.clone().applyMatrix4(inverse),
      plane: new Plane().setFromNormalAndCoplanarPoint(normal, hit.point), moving: false,
    }
    controls.enabled = false
    canvas.setPointerCapture(event.pointerId)
    canvas.focus({ preventScroll: true })
    canvas.style.cursor = 'grabbing'
  }
  function move(event) {
    if (!drag || drag.id !== event.pointerId || !visible()) return
    if (!drag.moving && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return
    const point = rayAt(event).intersectPlane(drag.plane, new Vector3())
    if (!point) return
    if (!drag.moving) {
      drag.moving = true
      callbacks.onGesture?.(true)
    }
    // Convert both pointer hits into the same parent frame, preserving the
    // distance from the grabbed surface to the node's own pivot.
    const delta = point.applyMatrix4(drag.inverse).sub(drag.grab)
    if (plane === 'horizontal') delta.y = 0
    drag.object.position.copy(drag.from).add(delta)
    drag.object.updateMatrixWorld(true)
    highlight()
  }
  function finish(event) {
    if (drag?.id !== event.pointerId) return
    if (!visible()) { cancel(); return }
    move(event)
    const { id, object, moving, from } = drag
    release(id)
    if (!moving) return
    callbacks.onGesture?.(false)
    callbacks.onSelect(description(selected))
    if (!object.position.equals(from)) callbacks.onMove(selected.node, object.position.toArray())
  }
  function release(id) {
    drag = undefined
    controls.enabled = enabled
    canvas.style.cursor = 'grab'
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
  }
  function cancel() {
    if (!drag) return
    const { id, object, from, moving } = drag
    release(id)
    object.position.copy(from)
    object.updateMatrixWorld(true)
    if (moving) callbacks.onGesture?.(false)
    highlight()
  }
  function cancelPointer(event) { if (event.pointerId === drag?.id) cancel() }
  function keyDown(event) { if (event.key === 'Escape') cancel() }
  const events = new AbortController()
  const { signal } = events
  canvas.style.cursor = 'grab'
  canvas.addEventListener('pointerdown', start, { capture: true, signal })
  canvas.addEventListener('pointermove', move, { signal })
  canvas.addEventListener('pointerup', finish, { signal })
  canvas.addEventListener('pointercancel', cancelPointer, { signal })
  canvas.addEventListener('lostpointercapture', cancelPointer, { signal })
  window.addEventListener('keydown', keyDown, { signal })
  window.addEventListener('blur', cancel, { signal })
  document.addEventListener('visibilitychange', resize, { signal })
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)

  return {
    async load(bytes) {
      const request = ++generation
      cancel()
      let parsed
      try { parsed = await parseGlb(bytes) }
      catch (error) {
        if (closed || generation !== request) return
        if (model) {
          scene.remove(model.scene)
          releaseModel(model)
          model = selected = undefined
          nodes.clear()
          outline.visible = false
          needsFit = true
          renderer.clear()
        }
        throw error
      }
      const next = parsed.model
      if (closed || generation !== request) { releaseModel(next); return }
      const previousSelection = selected?.node
      if (model) {
        scene.remove(model.scene)
        releaseModel(model)
      }
      model = next
      scene.add(model.scene)
      model.scene.updateMatrixWorld(true)
      nodes = sceneNodes(model)
      let reflective = false
      model.scene.traverse(object => {
        if (!object.isMesh) return
        for (const material of [object.material].flat()) {
          // Unspecified glTF materials have no identifying surface. Give
          // them a neutral studio finish only in this view.
          if (model.parser.associations.get(material)?.materials === undefined && !material.vertexColors) {
            material.color.setHex(0x238592)
            material.metalness = 0.08
            material.roughness = 0.65
          }
          if (material.metalness > 0.3) reflective = true
        }
      })
      if (reflective && !environment) {
        const room = new RoomEnvironment()
        const generator = new PMREMGenerator(renderer)
        environment = generator.fromScene(room)
        room.dispose()
        generator.dispose()
      }
      scene.environment = reflective ? environment.texture : null
      callbacks.onNodes(Array.from(nodes.values(), description))
      select(previousSelection)
      callbacks.onIssue(parsed.issue)
      resize()
    },
    select,
    focus() { frameObject(selected?.object ?? model?.scene, false) },
    reset() { frameObject(model?.scene, true) },
    setPlane(value) { cancel(); plane = value },
    setEnabled(value) {
      enabled = value
      if (!value) cancel()
      controls.enabled = value
    },
    dispose() {
      closed = true
      cancel()
      events.abort()
      observer.disconnect()
      cancelAnimationFrame(frame)
      controls.dispose()
      grid.dispose()
      outline.dispose()
      environment?.dispose()
      releaseModel(model)
      renderer.dispose()
    },
  }
}
