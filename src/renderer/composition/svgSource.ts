export function decodeSvg(bytes: Uint8Array) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(bytes)
}

// The XML declaration must describe the new bytes, including on export.
export function encodeSvg(source: string) {
  const utf8 = source.replace(/^(\s*<\?xml\s+[^?]*?encoding\s*=\s*["'])[^"']+/i, '$1UTF-8')
  return new TextEncoder().encode(utf8)
}
