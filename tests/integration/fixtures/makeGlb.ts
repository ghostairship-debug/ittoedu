// One triangle shared by two nodes. The BIN chunk includes non-UTF-8 bytes.
export function makeGlb() {
  const positions = Buffer.alloc(36)
  const vertices = [-1, 0, 0, 1, 0, 0, 0, 1, 0]
  vertices.forEach((value, index) => positions.writeFloatLE(value, index * 4))
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: '左翼', mesh: 0, translation: [-2.5, 0, 1] }, { name: '右翼', mesh: 0, translation: [3, 1.25, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: positions.length }],
    bufferViews: [{ buffer: 0, byteLength: positions.length, target: 34962 }],
    accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 3, min: [-1, 0, 0], max: [1, 1, 0] }],
  }))
  const length = Math.ceil(json.length / 4) * 4
  const glb = Buffer.alloc(20 + length + 8 + positions.length, 0x20)
  glb.write('glTF', 0)
  glb.writeUInt32LE(2, 4)
  glb.writeUInt32LE(glb.length, 8)
  glb.writeUInt32LE(length, 12)
  glb.write('JSON', 16)
  json.copy(glb, 20)
  glb.writeUInt32LE(positions.length, 20 + length)
  glb.writeUInt32LE(0x004e4942, 24 + length)
  positions.copy(glb, 28 + length)
  return glb
}
