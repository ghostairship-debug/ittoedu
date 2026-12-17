/** State can change without replacing the control. Used for live, saved and
 * source paths. Keep self-contained for the standalone HTML reader. */
export function htmlAuthorClasses(tag: string, value: string) {
  return value.split(/\s+/).filter(token => token &&
    !/^(?:(?:is|has)-)?(?:active|selected|playing|paused|hidden|open|closed|focused|hovered|disabled)$/.test(token)
    && !(tag === 'button' && /^(?:is-)?(?:current|done)$/.test(token))
    && !((tag === 'button' || tag === 'a') && /^(?:is-)?visited$/.test(token)))
}
