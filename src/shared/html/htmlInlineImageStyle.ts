/** Same paragraph wrap in source edits and in the embedded DOM consumer. */
export function htmlInlineImageStyle(side: 'left' | 'right') {
  return { position: 'static', float: side, 'max-width': '42%',
    margin: side === 'left' ? '0 .8em .3em 0' : '0 0 .3em .8em' }
}
