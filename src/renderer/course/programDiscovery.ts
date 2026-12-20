import { routeTextPreviews } from './programRoutePreviews'
import { verifiedAuthorRoute } from '../../components/web/authoringLocation'
import { createBrowserUuid } from '../../shared/browser/createBrowserUuid'
import type { ComponentAuthorRoute, ComponentAuthorRouteStep } from '../../shared/contracts/component-platform/runtime'
import { observeProgram, type ObservedProgram, type ObservedProgramState } from './programDiscoveryProbe'
import { programDiscoverySource, type ProgramLiteral } from './programDiscoverySource'

export type ProgramLocationStep = ComponentAuthorRouteStep
export interface ProgramLocationText {
  path: number[]
  elementPath?: number[]
  textIndex?: number
  text: string
  sharedWith: string[]
  context?: ObservedProgramState['anchors']
  /** A whole literal, including the quotes, in this exact HTML revision. */
  source?: { from: number; to: number }
}
export interface ProgramLocation extends ComponentAuthorRoute {
  id: string
  /** Only explicit, unambiguous choice identities are suitable for saved routes. */
  stable: boolean
  completion?: boolean
  detail?: string
  title: string
  titlePath?: number[]
  parentId?: string
  texts: ProgramLocationText[]
}

const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'

async function probe(source: string, scriptStart: number, signal?: AbortSignal): Promise<ObservedProgram | undefined> {
  return runProgramProbe<ObservedProgram>(nonce => {
    const observer = '(' + observeProgram.toString().replace(/<\/script/gi, '<\\/script') + ')(' + JSON.stringify(nonce) + ');\n'
    // Keep original body childNodes, including the parser's script element.
    return source.slice(0, scriptStart) + observer + source.slice(scriptStart)
  }, signal)
}

export async function runProgramProbe<T>(render: (nonce: string) => string, signal?: AbortSignal) {
  if (signal?.aborted) return
  const nonce = createBrowserUuid(), leaseId = 'component-' + nonce
  const html = render(nonce).replace(/^(\s*<!doctype[^>]*>)?/i, '$&' + policy)
  const desktop = window.desktopAPI
  const lease = desktop?.createComponentBootstrap && desktop.releaseComponentBootstrap
    ? await desktop.createComponentBootstrap({ leaseId, html }) : undefined
  const frame = document.createElement('iframe')
  frame.sandbox.add('allow-scripts')
  frame.inert = true
  frame.referrerPolicy = 'no-referrer'
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, { position: 'fixed', left: '0', top: '0', width: '1120px', height: '740px', opacity: '0', pointerEvents: 'none' })
  const url = lease?.url ?? URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  try {
    if (signal?.aborted) return
    return await new Promise<T | undefined>(resolve => {
      const finish = (result?: T) => {
        clearTimeout(timer)
        window.removeEventListener('message', receive)
        signal?.removeEventListener('abort', cancel)
        resolve(result)
      }
      const cancel = () => finish()
      const receive = (event: MessageEvent) => {
        if (event.source === frame.contentWindow && event.data?.nonce === nonce) finish(event.data.result)
      }
      const timer = setTimeout(cancel, 2500)
      window.addEventListener('message', receive)
      signal?.addEventListener('abort', cancel, { once: true })
      frame.src = url
      document.body.append(frame)
      // Give the sandbox a viewport before its DOMContentLoaded probe.
      frame.getBoundingClientRect()
    })
  } finally {
    frame.remove()
    if (lease) await desktop!.releaseComponentBootstrap!({ leaseId })
    else URL.revokeObjectURL(url)
  }
}

const pathId = (path: number[]) => path.join('.')
const address = (steps: ComponentAuthorRouteStep[]) => steps.map(step => pathId(step.path)).join('/')

// Perturb only strings actually rendered as complete fields. A same-label
// button in a different arm of a conditional may come from a different literal.
async function traceSources(html: string, start: number, literals: ProgramLiteral[], states: ObservedProgramState[], signal?: AbortSignal) {
  const rendered = new Set(states.flatMap(state => state.texts.map(t => t.text)))
  const candidates = literals.filter(item => rendered.has(item.value))
  const sources = new Map<string, ProgramLiteral>()
  if (!candidates.length) return sources
  const marker = 'glx' + createBrowserUuid() + '-'
  let copy = html
  for (let i = candidates.length - 1; i >= 0; i--) {
    const item = candidates[i]!
    copy = copy.slice(0, item.from) + JSON.stringify(marker + i) + copy.slice(item.to)
  }
  const traced = await probe(copy, start, signal)
  for (const state of traced?.states ?? []) {
    const route = address(state.steps)
    for (const text of state.texts) if (text.text.startsWith(marker)) {
      const item = candidates[Number(text.text.slice(marker.length))]
      if (item) sources.set(route + ':' + pathId(text.path), item)
    }
  }
  return sources
}

type Occurrence = { scene: ProgramLocation; field: ProgramLocationText; anchors: ObservedProgramState['anchors'] }

/** When equal labels at the same address came from distinct literals, find
 * one live readout that distinguishes their owners, including later scenes
 * that still display the same field. Never persist probe offsets or a route. */
function groupFields(group: Occurrence[]) {
  const owners = new Set(group.map(o => o.field.source?.from))
  if (owners.size > 1 && !owners.has(undefined)) {
    const identity = (path: ObservedProgramState['anchors'][number]['path']) =>
      JSON.stringify(path.map(({ tag, attributes }) => [tag, attributes?.id]))
    for (const { path } of group[0]!.anchors) {
      const key = identity(path)
      const values = new Map<string, number>()
      for (const { field, anchors } of group) {
        const matches = anchors.filter(anchor => identity(anchor.path) === key)
        if (matches.length !== 1) { values.clear(); break }
        const value = matches[0]!.value, owner = field.source!.from
        if (values.has(value) && values.get(value) !== owner) { values.clear(); break }
        values.set(value, owner)
      }
      if (!values.size) continue
      for (const { field } of group) field.context = [...values].flatMap(([value, owner]) =>
        owner === field.source!.from ? [{ path, value }] : [])
      break
    }
  }
  for (const { scene, field } of group) field.sharedWith = group.filter(other => other.scene !== scene &&
    (!field.context || other.field.source?.from === field.source?.from)).map(other => other.scene.id)
}

function locationsFor(html: string, { states, reset, initialChoice }: ObservedProgram, sources: Map<string, ProgramLiteral>) {
  const paths = states.map(state => new Map(state.texts.map(t => [pathId(t.path), t.text])))
  const result: ProgramLocation[] = []
  const previews = new Map<ProgramLocation, ObservedProgramState['preview']>()
  const groups = new Map<string, Occurrence[]>()
  const byAddress = new Map<string, ProgramLocation>()
  for (const [index, { steps, texts, completion, anchors, preview }] of states.entries()) {
    const route = address(steps)
    const changed = texts.filter(field => {
      const key = pathId(field.path)
      return completion ? !paths.some((other, i) => i !== index && other.has(key)) : paths.some(other => other.get(key) !== field.text)
    })
    const content = changed.filter(t => !t.control)
    const heading = content.find(t => t.heading)
    const target = heading ?? content.find(t => paths.every((other, i) => i === index || other.get(pathId(t.path)) !== t.text)) ?? content[0] ?? changed[0]
    if (!target) continue
    const parent = steps.length ? byAddress.get(completion ? '' : address(steps.slice(0, -1))) : undefined
    if (steps.length && !parent) continue
    const step = steps.at(-1)
    const key = step?.key
    const stable = !initialChoice && (!step || (completion ? steps.every(s => s.key) && new Set(steps.map(s => s.key)).size === steps.length
      : !!key && !!parent?.stable && states.filter(s => !s.completion && s.steps.at(-1)?.key === key
        && address(s.steps.slice(0, -1)) === address(steps.slice(0, -1))).length === 1))
    const id = !stable ? 'view/' + route : !step ? 'start' : completion
      ? 'complete/' + steps.map(s => encodeURIComponent(s.key!)).sort().join('/')
      : parent!.id + '/' + encodeURIComponent(key!)
    const choice = initialChoice && (step ?? reset)
    const location: ProgramLocation = {
      id, stable, completion, parentId: choice ? undefined : parent?.id, reset, steps,
      title: choice ? choice.label : !step ? '开场' : heading?.text.trim() ?? (completion ? '收束' : step.label),
      detail: choice ? heading?.text.trim() : undefined,
      titlePath: choice ? choice.labelPath : step ? heading?.path ?? (completion ? undefined : step.labelPath) : undefined,
      expected: { path: target.path, text: target.text },
      texts: changed.map(({ path, text, elementPath, textIndex }) => {
        const literal = sources.get(route + ':' + pathId(path))
        const source = literal?.value === text ? { from: literal.from, to: literal.to } : undefined
        return { path, text, source, elementPath, textIndex, sharedWith: [] }
      }),
    }
    for (const field of location.texts) {
      const key = JSON.stringify([field.elementPath, field.textIndex, field.text])
      const group = groups.get(key) ?? []
      group.push({ field, scene: location, anchors }); groups.set(key, group)
    }
    result.push(location)
    previews.set(location, preview)
    byAddress.set(route, location)
  }
  for (const group of groups.values()) if (group.length > 1) groupFields(group)
  for (const scene of result) verifiedAuthorRoute(html, scene, previews.get(scene)!, scene.texts.flatMap(({ path, text, context }) =>
    context ? [{ path, text, context }] : []))
  return result.length > 1 ? result : []
}

/** Discover finite, reversible local choices. Other programs retain normal editing and playback. */
export async function discoverProgramLocations(html: string, signal?: AbortSignal): Promise<ProgramLocation[]> {
  try {
    if (signal?.aborted) return []
    // Retain the existing scene identities and bookmarks for reversible
    // choices. A guarded data route can instead expose its text statically.
    const source = programDiscoverySource(html)
    if (!source) return routeTextPreviews(html)
    const observed = await probe(source.preview, source.start, signal)
    if (!observed) return signal?.aborted ? [] : routeTextPreviews(html)
    const sources = await traceSources(source.preview, source.start, source.literals, observed.states, signal)
    if (signal?.aborted) return []
    const locations = locationsFor(html, observed, sources)
    return locations.length ? locations : routeTextPreviews(html)
  } catch {
    // Unsupported syntax or an unavailable preview is local to the directory.
    return []
  }
}
