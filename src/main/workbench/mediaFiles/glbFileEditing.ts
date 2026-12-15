import { parseExpressionAt, type ObjectExpression } from 'acorn'
import type { MediaFileContent, MediaFileOperation } from '../../../shared/workbench/mediaFiles'

type Move = Extract<MediaFileOperation, { type: 'glb.move' }>
type Glb = Extract<MediaFileContent, { kind: 'glb' }>
interface Scene {
  nodes?: Array<{ name?: string; skin?: number; matrix?: number[] }>
  animations?: Array<{ channels: Array<{ target: {
    node?: number; path?: string; extensions?: { KHR_animation_pointer?: { pointer?: string } }
  } }> }>
}

export function isGlb(bytes: Uint8Array) {
  return bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46
}

function field(object: ObjectExpression, name: string) {
  for (const item of object.properties) {
    if (item.type === 'Property' && item.key.type === 'Literal' && item.key.value === name) return item.value
  }
}

/** Patch only the selected JSON values. Vendor metadata may contain identifiers
 * whose digits wouldn't survive a JSON.parse/stringify round trip. */
function moveNodes(source: string, scene: Scene, moves: Map<number, Move['translation']>) {
  const root = parseExpressionAt(source, 0, { ecmaVersion: 'latest' })
  const nodes = root.type === 'ObjectExpression' ? field(root, 'nodes') : undefined
  const changes: Array<{ from: number; to: number; value: string }> = []
  for (const [index, translation] of moves) {
    const node = scene.nodes?.[index], record = nodes?.type === 'ArrayExpression' && nodes.elements[index]
    if (!node || !record || record.type !== 'ObjectExpression') throw new Error(`找不到 GLB 节点 ${index}，请重新选择。`)
    const label = node.name || `节点 ${index}`
    if (node.skin !== undefined) throw new Error(`“${label}”由骨骼定位，请移动骨架或其父级。`)
    const location = `/nodes/${index}/translation`
    if (scene.animations?.some(clip => clip.channels.some(({ target }) => {
      const pointer = target.extensions?.KHR_animation_pointer?.pointer
      return target.node === index && target.path === 'translation' || pointer === location || pointer?.startsWith(location + '/')
    }))) throw new Error(`“${label}”的位置由动画控制，请移动它的父级。`)

    const matrix = field(record, 'matrix'), position = field(record, 'translation')
    if (matrix) {
      if (matrix.type !== 'ArrayExpression' || matrix.elements.length !== 16 || !node.matrix?.every(Number.isFinite))
        throw new Error(`“${label}”的变换矩阵不完整，无法修改位置。`)
      // glTF matrices are column-major. Leave the full basis, including its scale, untouched.
      changes.push({ from: matrix.elements[12]!.start, to: matrix.elements[14]!.end, value: translation.join(',') })
    } else if (position) {
      changes.push({ from: position.start, to: position.end, value: JSON.stringify(translation) })
    } else {
      const at = record.start + 1
      changes.push({ from: at, to: at, value: `"translation":${JSON.stringify(translation)}${record.properties.length ? ',' : ''}` })
    }
  }
  let previous = 0
  const parts: string[] = []
  for (const { from, to, value } of changes.sort((a, b) => a.from - b.from)) {
    parts.push(source.slice(previous, from), value)
    previous = to
  }
  return parts.join('') + source.slice(previous)
}

export function prepareGlbFile(bytes: Uint8Array, operations: readonly MediaFileOperation[]): Glb {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (buffer.length < 20 || buffer.readUInt32LE(4) !== 2 || buffer.readUInt32LE(16) !== 0x4e4f534a)
    throw new Error('无法读取 GLB 2.0 模型的 JSON 区块。')
  const jsonEnd = 20 + buffer.readUInt32LE(12)
  if (jsonEnd > buffer.length || buffer.readUInt32LE(8) !== buffer.length) throw new Error('GLB 文件长度与头部记录不符，请检查模型是否完整。')
  let source: string, scene: Scene
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(20, jsonEnd))
    scene = JSON.parse(source)
  } catch { throw new Error('GLB 的场景数据无法解析。') }
  const content: Glb = { kind: 'glb', mimeType: 'model/gltf-binary', bytes, editable: true }
  if (!operations.length) return content
  const moves = new Map<number, Move['translation']>()
  for (const operation of operations) {
    if (operation.type !== 'glb.move') throw new Error('GLB 模型只能应用三维节点编辑。')
    moves.set(operation.node, operation.translation)
  }
  const json = Buffer.from(moveNodes(source, scene, moves), 'utf8')
  const padded = Math.ceil(json.length / 4) * 4
  // The renderer passes the backing ArrayBuffer directly to GLTFLoader.
  const output = Buffer.alloc(20 + padded + buffer.length - jsonEnd)
  buffer.copy(output, 0, 0, 20)
  output.writeUInt32LE(output.length, 8)
  output.writeUInt32LE(padded, 12)
  json.copy(output, 20)
  output.fill(0x20, 20 + json.length, 20 + padded)
  buffer.copy(output, 20 + padded, jsonEnd)
  return { ...content, bytes: output }
}
