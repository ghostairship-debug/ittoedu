import type { DocumentAcceptedChange, DocumentHistoryAction, DocumentHistoryEntry, DocumentModel, DocumentModelUpdate, DocumentResources,
  DocumentStateTransition, DurableDocumentState } from '../../shared/workbench/document'
import { isSourceDocumentModel } from '../../shared/workbench/document'
import { documentSourceReplacement, sourceEditsFromChanges, type SourceEdit, type SourceRangeChange } from '../../shared/document/sourceMerge'
import { documentEqual } from './documentEqual'

// Revisions order accepted operations, including Undo and Redo. A newer command
// on top of History always represents an edit after the last acknowledged save.
const savedContentChecks = new WeakMap<DurableDocumentState, boolean>()
export function documentHasUnsavedChanges(state: DurableDocumentState): boolean {
  const { model, savedModel, savedRevision } = state
  if (savedRevision === state.revision) return false
  if (savedRevision === null || !savedModel || (state.past.at(-1)?.revision ?? 0) > savedRevision) return true
  // History may have returned to the saved content. Check this immutable state
  // once across journal, UI and close reads. Only the session revision is incidental.
  const known = savedContentChecks.get(state)
  if (known !== undefined) return !known
  const matches = documentEqual(model, savedModel)
  savedContentChecks.set(state, matches)
  return !matches
}

// A small V8 substring can pin an entire old source through the shared history/receipt.
// Detach it once, without copying whole replacements or recoding UTF-16.
function historyText(value: string, sourceLength: number): string {
  return value.length > 1 && value.length * 2 < sourceLength ? structuredClone(value) : value
}

export function createDocumentAcceptedChange(before: DocumentModel, after: DocumentModel,
  sourceCommand?: SourceEdit | readonly SourceEdit[], sourceChanges?: readonly SourceRangeChange[]): DocumentAcceptedChange {
  if (before.kind === after.kind && isSourceDocumentModel(before) && isSourceDocumentModel(after)) {
    const commandEdits = sourceCommand && ('from' in sourceCommand ? [sourceCommand] : sourceCommand)
    const exact = (sourceChanges && sourceEditsFromChanges(before.source, after.source, sourceChanges)) ?? commandEdits
    const replacement = exact === undefined ? documentSourceReplacement(before.source, after.source) : undefined
    return { kind: 'source', documentKind: before.kind,
      edits: (exact ?? (replacement ? [replacement] : [])).map(edit => ({
        from: edit.from, removed: historyText(before.source.slice(edit.from, edit.to), before.source.length),
        text: historyText(edit.text, after.source.length),
      })),
      beforeResources: before.resources, afterResources: after.resources }
  }
  return { kind: 'replace', before, after }
}

/** Canonical execution coordinates come from accepted effects, never advisory input. */
export function documentAcceptedSourceRanges(effect: DocumentAcceptedChange, direction: 'forward' | 'inverse'): SourceRangeChange[] | undefined {
  if (effect.kind !== 'source') return
  let offset = 0
  const located = effect.edits.map(edit => {
    const from = edit.from + offset
    offset += edit.text.length - edit.removed.length
    return { edit, from }
  })
  if (direction === 'inverse') located.reverse()
  return located.map(({ edit, from }) => ({ from,
    to: from + (direction === 'forward' ? edit.removed.length : edit.text.length),
    inserted: direction === 'forward' ? edit.text.length : edit.removed.length }))
}

/** Preserve the actual source replacements while Undo/Redo traverse an entire
 * History group. Their coordinates are the model at each execution step. */
export function documentHistorySourceRanges(entry: DocumentHistoryEntry, direction: 'forward' | 'inverse'): SourceRangeChange[] | undefined {
  if (!entry.effects) return
  const effects = direction === 'forward' ? entry.effects : [...entry.effects].reverse()
  const result: SourceRangeChange[] = []
  for (const effect of effects) {
    const ranges = documentAcceptedSourceRanges(effect, direction)
    if (!ranges) return
    result.push(...ranges)
  }
  return result
}

export function applyDocumentAcceptedChange(model: DocumentModel, change: DocumentAcceptedChange, direction: 'forward' | 'inverse'): DocumentModel {
  if (change.kind === 'replace') return direction === 'forward' ? change.after : change.before
  const resources = direction === 'forward' ? change.afterResources : change.beforeResources
  if (!isSourceDocumentModel(model) || model.kind !== change.documentKind) throw new Error('已接受源文变化与文档类型不一致')
  let source = model.source
  let offset = 0
  const located = change.edits.map(edit => {
    const at = edit.from + offset
    offset += edit.text.length - edit.removed.length
    return { ...edit, at }
  })
  const edits = direction === 'forward' ? located : located.reverse()
  for (const edit of edits) {
    const removed = direction === 'forward' ? edit.removed : edit.text
    const text = direction === 'forward' ? edit.text : edit.removed
    if (!Number.isSafeInteger(edit.from) || edit.from < 0 || source.slice(edit.at, edit.at + removed.length) !== removed) throw new Error('已接受源文变化无法还原当前版本')
    source = source.slice(0, edit.at) + text + source.slice(edit.at + removed.length)
  }
  return { kind: model.kind, source, resources }
}

/** Transport the same accepted facts, omitting every unchanged resource byte. */
export function createDocumentModelUpdate(change: DocumentAcceptedChange): DocumentModelUpdate | undefined {
  if (change.kind === 'replace') return
  // Media handles belong to the container. A changed handle requires a full
  // snapshot, while ordinary edits only replace the affected project files.
  if (!documentEqual(change.beforeResources.glx, change.afterResources.glx)) return
  const diff = (before: Record<string, Uint8Array>, after: Record<string, Uint8Array>) => Object.fromEntries(
    [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(id => before[id] !== after[id])
      .map(id => [id, Object.hasOwn(after, id) ? after[id] : null]))
  const components = Object.fromEntries([...new Set([...Object.keys(change.beforeResources.components), ...Object.keys(change.afterResources.components)])]
    .filter(id => change.beforeResources.components[id] !== change.afterResources.components[id])
    .map(id => [id, Object.hasOwn(change.afterResources.components, id)
      ? diff(change.beforeResources.components[id] ?? {}, change.afterResources.components[id]) : null]))
  const resources = { assets: diff(change.beforeResources.assets, change.afterResources.assets), components }
  return { kind: 'source', documentKind: change.documentKind, edits: change.edits, resources }
}

/** A renderer applies committed state facts to the exact base; no author command runs. */
export function applyDocumentModelUpdate(model: DocumentModel, update: DocumentModelUpdate): DocumentModel {
  const resources: DocumentResources = { ...model.resources, assets: { ...model.resources.assets }, components: { ...model.resources.components } }
  for (const [id, bytes] of Object.entries(update.resources.assets)) {
    if (bytes === null) delete resources.assets[id]
    else Object.defineProperty(resources.assets, id, { value: bytes, enumerable: true, configurable: true, writable: true })
  }
  for (const [id, changes] of Object.entries(update.resources.components)) {
    if (changes === null) { delete resources.components[id]; continue }
    const files = { ...resources.components[id] }
    for (const [name, bytes] of Object.entries(changes)) {
      if (bytes === null) delete files[name]
      else Object.defineProperty(files, name, { value: bytes, enumerable: true, configurable: true, writable: true })
    }
    Object.defineProperty(resources.components, id, { value: files, enumerable: true, configurable: true, writable: true })
  }
  return applyDocumentAcceptedChange(model, { ...update, beforeResources: model.resources, afterResources: resources }, 'forward')
}

export function applyDocumentHistoryEntry(model: DocumentModel, entry: DocumentHistoryEntry, direction: 'forward' | 'inverse'): DocumentModel {
  if (!entry.effects) {
    const legacy = direction === 'forward' ? entry.after : entry.before
    if (!legacy) throw new Error('历史记录缺少已接受状态')
    return legacy
  }
  const effects = direction === 'forward' ? entry.effects : [...entry.effects].reverse()
  return effects.reduce((current, effect) => applyDocumentAcceptedChange(current, effect, direction), model)
}

export function compactDocumentHistory(entry: DocumentHistoryEntry,
  current?: DocumentModel, direction: 'forward' | 'inverse' = 'inverse'): DocumentHistoryEntry {
  if (entry.effects) return entry
  if (!entry.before || !entry.after) throw new Error('历史记录缺少原始状态')
  const { before, after, ...metadata } = entry
  let effect = createDocumentAcceptedChange(before, after)
  if (current) {
    // Legacy snapshots were exact replacements. Keep that meaning for an old discontinuous stack;
    // ordinary coherent history can use the small accepted effect without retaining whole models.
    try {
      if (!documentEqual(applyDocumentAcceptedChange(current, effect, direction), direction === 'forward' ? after : before)) effect = { kind: 'replace', before, after }
    } catch { effect = { kind: 'replace', before, after } }
  }
  return { ...metadata, effects: [effect] }
}

export function compactDocumentRecovery(state: DurableDocumentState): DurableDocumentState {
  const stack = (entries: DocumentHistoryEntry[], direction: 'forward' | 'inverse') => {
    let current = state.model
    return [...entries].reverse().map(entry => {
      const compact = compactDocumentHistory(entry, current, direction)
      current = applyDocumentHistoryEntry(current, compact, direction)
      return compact
    }).reverse()
  }
  let current = state.model
  const operations = [...state.operations].reverse().map(receipt => {
    const { before, after, sourceChange: source, ...metadata } = receipt
    if (metadata.effect) { current = applyDocumentAcceptedChange(current, metadata.effect, 'inverse'); return metadata }
    let effect: DocumentAcceptedChange | undefined
    if (source?.kind === 'edits') effect = { ...source, kind: 'source' }
    else if (before && after) {
      effect = createDocumentAcceptedChange(before, after)
      try { if (!documentEqual(applyDocumentAcceptedChange(current, effect, 'inverse'), before)) effect = { kind: 'replace', before, after } }
      catch { effect = { kind: 'replace', before, after } }
    } else if (source?.kind === 'changed' && isSourceDocumentModel(current)) effect = createDocumentAcceptedChange(
      { ...current, source: source.before }, { ...current, source: source.after })
    if (effect) { current = applyDocumentAcceptedChange(current, effect, 'inverse'); return { ...metadata, effect } }
    return { ...metadata, ...(source ? { sourceChange: source } : {}) }
  }).reverse()
  return { ...state, past: stack(state.past, 'inverse'), future: stack(state.future, 'forward'), operations }
}

function sameEntries(left: readonly unknown[], right: readonly unknown[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

function historyAction(before: DurableDocumentState, after: DurableDocumentState): DocumentHistoryAction | undefined {
  if (sameEntries(before.past, after.past) && sameEntries(before.future, after.future)) return
  if (before.past.length && sameEntries(after.past, before.past.slice(0, -1))
    && sameEntries(after.future, [...before.future, before.past.at(-1)])) return { type: 'undo' }
  if (before.future.length && sameEntries(after.future, before.future.slice(0, -1))
    && sameEntries(after.past, [...before.past, before.future.at(-1)])) return { type: 'redo' }
  if (after.future.length === 0 && after.past.length === before.past.length + 1
    && sameEntries(after.past.slice(0, -1), before.past)) return { type: 'push', entry: after.past.at(-1)! }
  const prior = before.past.at(-1), next = after.past.at(-1)
  if (prior?.effects && next?.effects && after.past.length === before.past.length && after.future.length === 0
    && sameEntries(before.past.slice(0, -1), after.past.slice(0, -1))
    && sameEntries(prior.effects, next.effects.slice(0, prior.effects.length))) {
    const { effects, before: _before, after: _after, ...entry } = next
    return { type: 'amend', entry, effects: effects.slice(prior.effects.length) }
  }
  return { type: 'replace', past: after.past, future: after.future }
}

export function createDocumentStateTransition(before: DurableDocumentState, after: DurableDocumentState,
  modelChange?: DocumentAcceptedChange): DocumentStateTransition {
  if (before.documentId !== after.documentId || after.sequence !== before.sequence + 1) throw new Error('文档状态变化缺少连续身份')
  const history = historyAction(before, after)
  const operation = after.operations.length === before.operations.length + 1 ? after.operations.at(-1) : undefined
  if (after.operations.length !== before.operations.length && !operation) throw new Error('文档回执变化无法定位')
  return { documentId: after.documentId, baseSequence: before.sequence, sequence: after.sequence, epoch: after.epoch,
    revision: after.revision, savedRevision: after.savedRevision, disposition: after.disposition ?? 'active',
    ...(before.binding !== after.binding ? { binding: after.binding } : {}), ...(modelChange ? { modelChange } : {}),
    // The accepted revision is already in the durable log. Only an in-flight
    // older save (or a different model) needs another full document image.
    ...(before.savedModel !== after.savedModel ? { savedModel: !after.savedModel ? { clear: true }
      : after.savedRevision === after.revision && documentEqual(after.savedModel, after.model)
        ? { current: true } : { model: after.savedModel } } : {}),
    ...(history ? { history } : {}), ...(operation ? { operation } : {}),
    ...(before.stoppedRuns.length !== after.stoppedRuns.length ? { stoppedRuns: after.stoppedRuns.slice(before.stoppedRuns.length) } : {}) }
}

export function applyDocumentStateTransition(before: DurableDocumentState, transition: DocumentStateTransition): DurableDocumentState {
  if (before.documentId !== transition.documentId || transition.baseSequence !== before.sequence
    || transition.sequence !== before.sequence + 1 || transition.epoch !== before.epoch) throw new Error('恢复变化的身份或顺序不连续')
  const next: DurableDocumentState = { ...before, schemaVersion: 3, sequence: transition.sequence, revision: transition.revision,
    savedRevision: transition.savedRevision, disposition: transition.disposition, epoch: transition.epoch,
    past: [...before.past], future: [...before.future], operations: [...before.operations], stoppedRuns: [...before.stoppedRuns] }
  if (transition.binding) next.binding = transition.binding
  if (transition.modelChange) next.model = applyDocumentAcceptedChange(next.model, transition.modelChange, 'forward')
  if (transition.savedModel) {
    if ('model' in transition.savedModel) next.savedModel = transition.savedModel.model
    else if ('current' in transition.savedModel) next.savedModel = next.model
    else delete next.savedModel
  }
  const history = transition.history
  if (history?.type === 'push') { next.past.push(history.entry); next.future = [] }
  else if (history?.type === 'amend') {
    const prior = next.past.at(-1)
    if (!prior?.effects) throw new Error('恢复历史追加缺少原分组')
    next.past[next.past.length - 1] = { ...history.entry, effects: [...prior.effects, ...history.effects] }
    next.future = []
  } else if (history?.type === 'undo') {
    const entry = next.past.pop()
    if (!entry) throw new Error('恢复撤销缺少历史记录')
    next.future.push(entry)
  } else if (history?.type === 'redo') {
    const entry = next.future.pop()
    if (!entry) throw new Error('恢复重做缺少历史记录')
    next.past.push(entry)
  } else if (history?.type === 'replace') { next.past = history.past; next.future = history.future }
  if (transition.operation) next.operations.push(transition.operation)
  if (transition.stoppedRuns) next.stoppedRuns.push(...transition.stoppedRuns)
  return next
}

/** Keep executable history adjacent to current. Receipts remain authoritative even
 * when their optional reconstruction payload cannot be used. The caller preserves
 * the original record before publishing this bounded recovery. */
export function isolateRecoveryHistory(input: DurableDocumentState, validate: (model: DocumentModel) => void): DurableDocumentState {
  const checked = new WeakSet<DocumentModel>()
  const check = (model: DocumentModel) => {
    if (!checked.has(model)) {
      validate(model)
      checked.add(model)
    }
    return model
  }
  check(input.model)
  const diagnostics = [...(input.recoveryDiagnostics ?? [])]
  const diagnostic = (message: string, error: unknown) => diagnostics.push(`${message}：${error instanceof Error ? error.message : String(error)}`)
  const effectAt = (effect: DocumentAcceptedChange, current: DocumentModel, direction: 'forward' | 'inverse') => {
    if (effect.kind === 'replace') { check(effect.before); check(effect.after) }
    const next = applyDocumentAcceptedChange(current, effect, direction)
    check(next)
    const restored = applyDocumentAcceptedChange(next, effect, direction === 'forward' ? 'inverse' : 'forward')
    check(restored)
    if (!documentEqual(check(current), check(restored))) throw new Error('历史变化与相邻内容不连续')
    return next
  }
  const stack = (entries: DocumentHistoryEntry[], direction: 'forward' | 'inverse') => {
    let current = input.model
    for (let index = entries.length - 1; index >= 0; index--) {
      try {
        const entry = entries[index]!
        if (entry.before) check(entry.before)
        if (entry.after) check(entry.after)
        if (entry.effects) {
          if (!entry.effects.length) throw new Error('历史记录缺少已接受变化')
          for (const effect of direction === 'forward' ? entry.effects : [...entry.effects].reverse()) current = effectAt(effect, current, direction)
        } else {
          const adjacent = direction === 'forward' ? entry.before : entry.after
          if (!adjacent || !documentEqual(check(current), check(adjacent))) throw new Error('历史快照与相邻内容不连续')
          current = applyDocumentHistoryEntry(current, entry, direction); check(current)
        }
      } catch (error) {
        diagnostic(`${direction === 'inverse' ? '撤销' : '重做'}历史在“${entries[index]?.operationId ?? index}”处不可执行，已保留相邻的 ${entries.length - index - 1} 项`, error)
        return entries.slice(index + 1)
      }
    }
    return entries
  }
  const past = stack(input.past, 'inverse'), future = stack(input.future, 'forward')
  let current = input.model, unavailable = false, changed = false
  const operations = [...input.operations].reverse().map(receipt => {
    if (receipt.historyUnavailable) { unavailable = true; return receipt }
    const hasPayload = receipt.effect || receipt.before || receipt.after || receipt.sourceChange && receipt.sourceChange.kind !== 'unchanged'
    if (!hasPayload) return receipt
    try {
      if (unavailable) throw new Error('较新的操作历史存在断点')
      if (receipt.before) check(receipt.before)
      if (receipt.after) check(receipt.after)
      if (receipt.effect) current = effectAt(receipt.effect, current, 'inverse')
      else if (receipt.sourceChange?.kind === 'edits') current = effectAt({ ...receipt.sourceChange, kind: 'source' }, current, 'inverse')
      else if (receipt.before && receipt.after) {
        if (!documentEqual(check(current), check(receipt.after))) throw new Error('操作快照与相邻内容不连续')
        current = receipt.before
      }
      else if (receipt.sourceChange?.kind === 'changed' && isSourceDocumentModel(current)) {
        if (current.source !== receipt.sourceChange.after) throw new Error('操作源文与相邻内容不连续')
        check({ ...current, source: receipt.sourceChange.after })
        current = { ...current, source: receipt.sourceChange.before }; check(current)
      }
      return receipt
    } catch (error) {
      if (!unavailable) diagnostic(`操作“${receipt.operationId}”的历史无法还原；操作回执与停止屏障仍保留`, error)
      unavailable = true; changed = true
      const { before: _before, after: _after, sourceChange: _sourceChange, effect: _effect, textChanges: _textChanges, ...metadata } = receipt
      return { ...metadata, historyUnavailable: true }
    }
  }).reverse()
  let savedModel = input.savedModel
  if (savedModel) try { check(savedModel) } catch (error) {
    diagnostic('已保存基线的内容不可读取；未改变已确认保存版本', error)
    savedModel = undefined
  }
  if (past === input.past && future === input.future && !changed && savedModel === input.savedModel) return input
  const { savedModel: _savedModel, ...state } = input
  return { ...state, ...(savedModel ? { savedModel } : {}), past, future, operations, recoveryDiagnostics: diagnostics }
}
