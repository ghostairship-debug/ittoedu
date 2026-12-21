export function escapeHtmlText(value: string): string {
  // HTML normalizes literal CR and CRLF before tokenizing. Preserve the DOM
  // value from the clipboard so the next hit, undo and cold open agree.
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replaceAll('\r', '&#13;')
}

export function escapeHtmlAttribute(value: string, quote: '"' | "'" | ''): string {
  const encoded = escapeHtmlText(value)
  if (quote === '"') return encoded.replace(/"/g, '&quot;')
  if (quote === "'") return encoded.replace(/'/g, '&#39;')
  return encoded.replace(/\s/g, match => `&#${match.charCodeAt(0)};`).replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}
