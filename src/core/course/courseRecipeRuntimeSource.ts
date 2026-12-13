import { parseRecipeData, type RecipeMechanism } from './courseRecipeData'

export const RECIPE_SUPPORT_ID = 'com.ittoedu.teaching.recipe-support.v2'
export const RECIPE_SUPPORT_IMPORT = '@guoling/recipe-support'
/** Ordinary, saved, editable module. The validator is the exact creation-time function. */
export const recipeSupportSource = `export const parseRecipeData = (${parseRecipeData.toString()});\n` + String.raw`
export const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
export const precision = value => Number(Number(value).toFixed(8));
`

const interactionStyle = '.teaching-interaction{height:100%;box-sizing:border-box;overflow:auto;padding:20px;border-radius:16px;background:#f1f5f9;font:22px sans-serif;color:#172554}.teaching-interaction button{font:inherit;background:white;border:1px solid #94a3b8;border-radius:6px;padding:8px 14px;margin:6px;cursor:pointer}.teaching-interaction button:focus-visible,.teaching-interaction input:focus-visible{outline:3px solid #2563eb}.teaching-interaction .status{min-height:32px;margin-top:12px}'

/** The generator shares boilerplate; the saved entry contains one mechanism and its editable business code. */
function interactiveObject(mechanism: RecipeMechanism, body: string, initialize: string, update: string, cleanup = ''): string {
  return `{
  mount({ root, instance, scope, interactions }) {
    if (!root) throw new Error('互动需要内容根元素');
    const doc = root.ownerDocument;
    let current = instance, data = parseRecipeData(instance.data, '${mechanism}'), disposed = false, feedback = '';
    const active = () => !disposed && scope.isActive();
    const make = (tag, text) => { const node = doc.createElement(tag); if (text !== undefined) node.textContent = String(text); return node; };
    const progressKey = 'component:' + instance.id + ':progress';
    function button(text, action, focusId, direction) {
      const node = make('button', text); node.type = 'button';
      node.addEventListener('click', () => { if (active()) { action(); render(focusId, direction); } });
      return node;
    }
    function shell(extraCss = '') {
      const style = make('style', ${JSON.stringify(interactionStyle)} + extraCss);
      const node = make('div'); node.className = 'teaching-interaction';
      if (typeof data.prompt === 'string' && data.prompt) node.append(make('p', data.prompt));
      root.replaceChildren(style, node); return node;
    }
    function status(node, reset) {
      node.append(button('重置', () => { reset(); feedback = '已重置'; }));
      const message = make('div', feedback); message.className = 'status'; message.setAttribute('role', 'status'); node.append(message);
    }
    function answer(correct) {
      feedback = correct ? data.success : data.failure;
      scope.state.set(progressKey, correct ? 1 : 0); scope.events.emit('answer', { correct, progress: correct ? 1 : 0 });
    }
${body}
    const dispose = () => { if (disposed) return; disposed = true; ${cleanup} root.replaceChildren(); };
    scope.cleanup(dispose);
    ${initialize}
    return {
      update(next) { const nextData = parseRecipeData(next.data, '${mechanism}'); ${update} },
      dispose
    };
  }
}`
}

function interactiveModule(object: string): string {
  return `import { parseRecipeData, clamp, precision } from '${RECIPE_SUPPORT_IMPORT}';
export default ${object};`
}

function interactiveSource(...args: Parameters<typeof interactiveObject>): string {
  return interactiveModule(interactiveObject(...args))
}

/** Visible button name used by the saved recipe and its pointer-path check. */
export function choiceOptionLabel(text: string, index: number): string {
  return String.fromCharCode(65 + index) + '. ' + text
}

/** The saved Source and the player check resolve feedback from the same selected options. */
export function choiceFeedback(selected: { feedback?: string }[], fallback: string, multiple = false): string {
  const details = selected.flatMap(option => option.feedback?.trim() ? [option.feedback] : [])
  return multiple ? [fallback, ...details].join(' ') : details[0] ?? fallback
}

const choiceBody = String.raw`
    const optionLabel = ${choiceOptionLabel.toString()};
    let chosen = new Set();
    function reset() { chosen = new Set(); feedback = ''; scope.state.set(progressKey, 0); }
    function render() {
      if (!active()) return;
      const node = shell('.teaching-interaction button[aria-pressed=true]{background:#dbeafe;border-color:#2563eb}');
      const multiple = data.selectionMode === 'multiple';
      data.options.forEach((text, index) => {
        const option = button(optionLabel(text, index), () => {
          if (multiple) { chosen.has(index) ? chosen.delete(index) : chosen.add(index); feedback = ''; }
          else { chosen = new Set([index]); answer(index === data.correct); }
        });
        option.setAttribute('aria-pressed', String(chosen.has(index))); node.append(option);
      });
      if (multiple) {
        const submit = button('提交选择', () => {
          const correct = data.correctIndices || [data.correct];
          answer(chosen.size === correct.length && correct.every(index => chosen.has(index)));
        });
        submit.disabled = !chosen.size; node.append(submit);
      }
      status(node, reset);
    }`

/** Versioned Source for new choices. Historical recipe Source keeps its index/answer contract. */
const stableChoiceBody = String.raw`
    const optionLabel = ${choiceOptionLabel.toString()};
    const resolveFeedback = ${choiceFeedback.toString()};
    if (data.contractVersion !== 3) throw new Error('data.contractVersion 应为当前选择题源码对应的 3；请修改该字段或同步修改组件源码。');
    const choiceKey = 'component:' + instance.id + ':choice';
    let chosen = new Set(), submitted = false;
    function result() {
      const optionIds = data.options.filter(option => chosen.has(option.id)).map(option => option.id);
      const correct = !submitted || !data.graded ? null : optionIds.length === data.correctOptionIds.length && data.correctOptionIds.every(id => chosen.has(id));
      return { instanceId: instance.id, optionIds, submitted, correct, progress: submitted && (correct === true || !data.graded) ? 1 : 0 };
    }
    function retain(emit = false) {
      const next = result();
      const fallback = !data.graded ? '已提交选择' : next.correct ? data.success : data.failure;
      feedback = submitted ? resolveFeedback(data.options.filter(option => chosen.has(option.id)), fallback, data.selectionMode === 'multiple') : '';
      scope.state.set(choiceKey, next); scope.state.set(progressKey, next.progress);
      if (emit) scope.events.emit('choice.change', next);
    }
    function reset(emit = true) { chosen = new Set(); submitted = false; retain(emit); }
    function restore() {
      const saved = scope.state.get(choiceKey);
      if (saved && typeof saved === 'object' && Array.isArray(saved.optionIds)
        && saved.optionIds.every(id => data.options.some(option => option.id === id))
        && (data.selectionMode === 'multiple' || saved.optionIds.length <= 1)) {
        chosen = new Set(saved.optionIds); submitted = saved.submitted === true && chosen.size > 0;
      }
      retain();
    }
    function fitChoice(node, message, restart) {
      const overflow = () => node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth;
      if (!node.clientHeight || !overflow()) return;
      // Reserve the heading's spare width for reset. The options can now wrap
      // as a group, with no unused trailing margins or separate reset row.
      const controls = make('div');
      controls.className = 'choices';
      for (const control of node.querySelectorAll('button')) {
        if (control !== restart || !data.prompt) controls.append(control);
      }
      node.append(controls);
      if (data.prompt) node.append(restart);
      node.append(message);
      node.classList.add('fit');
      node.style.lineHeight = '1.2';
      if (!overflow()) return;
      // Search actual line breaks, preserving the author's type when possible.
      // A smaller authored size is never reduced further. Keep scrolling when
      // even the smallest readable layout cannot hold the full explanation.
      let high = Math.ceil(parseFloat(getComputedStyle(node).fontSize));
      if (high <= 18) return;
      let low = 18;
      while (high - low > 1) {
        const mid = Math.floor((high + low) / 2);
        node.style.fontSize = mid + 'px';
        if (overflow()) high = mid;
        else low = mid;
      }
      node.style.fontSize = low + 'px';
    }
    function render() {
      if (!active()) return;
      const node = shell('.teaching-interaction{position:relative}.teaching-interaction .status{overflow-wrap:anywhere}'
        + '.teaching-interaction button[aria-pressed=true]{background:#dbeafe;border-color:#2563eb}'
        + '.teaching-interaction.page-choice{background:transparent;padding:0;border-radius:0}'
        + '.page-choice p{margin:0 0 .45em}.teaching-interaction.page-choice button{color:inherit;background:transparent;border-color:currentColor;margin:0 .4em .32em 0;max-width:100%;white-space:normal;overflow-wrap:anywhere}'
        + '.teaching-interaction.page-choice button[aria-pressed=true]{background:color-mix(in srgb,currentColor 12%,transparent);border-color:currentColor;box-shadow:inset 0 0 0 1px currentColor}'
        + '.teaching-interaction.page-choice button:focus-visible{outline-color:currentColor}.page-choice .status{margin-top:.4em;min-height:1.35em}'
        + '.page-choice.compact p{margin-bottom:.2em}.page-choice.compact button[data-option-id]{margin-bottom:.16em}.page-choice.compact .status{margin-top:0}'
        + '.teaching-interaction .status + button{display:block;font-size:.8em;line-height:1.2;padding:0 .5em;margin:0;min-height:24px}'
        + '.page-choice .status:empty{min-height:0;margin:0}'
        + '.page-choice.fit{display:grid;grid-template-columns:minmax(0,1fr) auto;grid-auto-rows:max-content;align-content:start;align-items:center;column-gap:.35em;overflow-wrap:anywhere}'
        + '.page-choice.fit p,.page-choice.fit .status{margin:0;min-height:0}'
        + '.page-choice.fit .status,.page-choice.fit .choices{grid-column:1/-1}'
        + '.page-choice.fit .choices{display:flex;flex-wrap:wrap;gap:.2em .35em}'
        + '.page-choice.fit p~.choices,.page-choice.fit .status:not(:empty){margin-top:.2em}'
        + '.teaching-interaction.page-choice.fit button{margin:0;min-height:28px;padding:.1em .34em;text-align:start;text-wrap:balance}'
        + '.page-choice.fit>button{grid-area:1/2;font-size:.85em}'
        + '.page-choice.fit .status{font-size:min(1em,max(18px,.85em));text-wrap:pretty}');
      // The formal object paints its background, padding and border outside the
      // sandbox. Carry its measured type into the controls without painting twice.
      const paint = current.style || {};
      let authored = Boolean(paint.background || paint['background-color'] || paint.backgroundColor || paint['background-image'] || paint.backgroundImage);
      for (const property of ['color','font-family','font-size','font-weight','font-style','line-height','letter-spacing','text-align']) {
        const value = paint[property] ?? paint[property.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())];
        if (typeof value !== 'string' && typeof value !== 'number') continue;
        authored = true;
        node.style.setProperty(property, typeof value === 'number' && ['font-size','letter-spacing'].includes(property) ? value + 'px' : String(value));
      }
      if (authored) node.classList.add('page-choice');
      const multiple = data.selectionMode === 'multiple';
      data.options.forEach((option, index) => {
        const control = button(optionLabel(option.text, index), () => {
          if (multiple) { chosen.has(option.id) ? chosen.delete(option.id) : chosen.add(option.id); submitted = false; }
          else { chosen = new Set([option.id]); submitted = true; }
          retain(true);
        });
        control.dataset.optionId = option.id; control.setAttribute('aria-pressed', String(chosen.has(option.id))); node.append(control);
      });
      if (multiple) {
        const submit = button('提交选择', () => { submitted = true; retain(true); });
        submit.disabled = !chosen.size; node.append(submit);
      }
      status(node, reset);
      const message = node.lastElementChild, restart = message.previousElementSibling;
      if (feedback) {
        const lastControl = restart.previousElementSibling;
        // Keep reset beside the last option when it already fits there. A
        // wrapped reset follows the answer so it cannot push feedback away.
        if (!authored || !lastControl || restart.offsetTop >= lastControl.offsetTop + lastControl.offsetHeight)
          node.insertBefore(message, restart);
        if (authored && node.scrollHeight > node.clientHeight) node.classList.add('compact');
      }
      if (authored) fitChoice(node, message, restart);
      if (feedback) {
        // Use the actual wrapped answer. Keep all of it visible when it fits; for
        // a longer explanation open at its first line inside the author's frame.
        const top = message.offsetTop;
        if (node.clientHeight) node.scrollTop = Math.min(top, Math.max(0, top + message.offsetHeight - node.clientHeight));
        if (node.scrollHeight > node.clientHeight) node.tabIndex = 0;
      }
    }`

const revealBody = String.raw`
    let progress = 0, offEnter = () => {};
    function reset() { progress = data.initialStep || 0; feedback = ''; scope.state.set(progressKey, progress); }
    function render() {
      if (!active()) return;
      const node = shell();
      data.steps.slice(0, progress).forEach((step, index) => node.append(make('p', (index + 1) + '. ' + step)));
      const next = button('下一步 →', () => {
        progress = Math.min(data.steps.length, progress + 1); scope.state.set(progressKey, progress);
        scope.events.emit('reveal.change', { step: progress, total: data.steps.length, progress: progress / data.steps.length });
      });
      next.disabled = progress >= data.steps.length; node.append(next); status(node, reset);
    }`

const dragBody = String.raw`
    let order = [], assignments = {}, selected = '', dragId = '', pointer = null;
    function reset() { order = data.items.map(item => item.id); assignments = {}; selected = ''; feedback = ''; scope.state.set(progressKey, 0); }
    function draggable(node, itemId) {
      node.draggable = true; node.dataset.dragItem = itemId; node.style.touchAction = 'none';
      node.addEventListener('dragstart', event => {
        if (!active()) { event.preventDefault(); return; }
        pointer = null; dragId = itemId; event.dataTransfer?.setData('text/plain', itemId);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'; node.dataset.dragging = 'true';
      });
      node.addEventListener('dragend', () => { dragId = ''; delete node.dataset.dragging; });
    }
    function dropTarget(node, target) {
      node.dataset.dropTarget = target;
      node.addEventListener('dragover', event => {
        if (active() && (dragId || event.dataTransfer?.types.includes('text/plain'))) {
          event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
        }
      });
      node.addEventListener('drop', event => {
        event.preventDefault(); event.stopPropagation(); const id = dragId || event.dataTransfer?.getData('text/plain'); dragId = '';
        if (id) applyDrop(id, target);
      });
    }
    function pointerDown(event) {
      if (!active() || event.button !== 0 && event.button !== undefined) return;
      const node = event.target.closest?.('[data-drag-item]');
      if (!node || !root.contains(node) || event.target.closest?.('button') && event.target !== node) return;
      pointer = { id: event.pointerId, itemId: node.dataset.dragItem, x: event.clientX, y: event.clientY, moved: false, element: node };
      node.setPointerCapture?.(event.pointerId);
    }
    function pointerMove(event) {
      if (!pointer || pointer.id !== event.pointerId || !active()) return;
      if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > 8) { pointer.moved = true; pointer.element.dataset.dragging = 'true'; event.preventDefault(); }
    }
    function pointerEnd(event) {
      if (!pointer || pointer.id !== event.pointerId) return;
      const previous = pointer; pointer = null; delete previous.element.dataset.dragging;
      if (previous.element.hasPointerCapture?.(event.pointerId)) previous.element.releasePointerCapture(event.pointerId);
      if (event.type !== 'pointercancel' && previous.moved && active()) {
        event.preventDefault(); const target = doc.elementFromPoint?.(event.clientX, event.clientY)?.closest?.('[data-drop-target]');
        if (target && root.contains(target)) applyDrop(previous.itemId, target.dataset.dropTarget);
      }
    }`

const sortBody = String.raw`
    function applyDrop(itemId, target) {
      if (!active() || !data.items.some(item => item.id === itemId)) return;
      const from = order.indexOf(itemId), to = target === '__end' ? order.length : order.indexOf(target);
      if (from < 0 || to < 0 || itemId === target) return;
      order.splice(from, 1); order.splice(target === '__end' ? order.length : order.indexOf(target), 0, itemId);
      feedback = '已调整顺序'; scope.events.emit('interaction.change', { mode: 'sort', order: [...order] }); render();
    }
    function render(focusId, direction) {
      if (!active()) return;
      const node = shell('.teaching-interaction .row{display:flex;align-items:center;gap:10px;padding:8px}.teaching-interaction .label{flex:1}.teaching-interaction [data-drag-item]{cursor:grab}.teaching-interaction [data-dragging]{opacity:.55}.teaching-interaction .target{padding:12px;border:2px dashed #64748b;border-radius:12px}');
      node.append(make('p', '拖动项目调整顺序；也可以使用上移、下移按钮。'));
      order.forEach((id, index) => {
        const item = data.items.find(value => value.id === id), row = make('div'); row.className = 'row'; draggable(row, id); dropTarget(row, id);
        const label = make('span', (index + 1) + '. ' + item.text); label.className = 'label'; row.append(label);
        [-1, 1].forEach(delta => {
          const move = button(delta < 0 ? '上移' : '下移', () => {
            [order[index], order[index + delta]] = [order[index + delta], order[index]];
            feedback = ''; scope.events.emit('interaction.change', { mode: 'sort', order: [...order] });
          }, id, delta);
          move.setAttribute('aria-label', item.text + (delta < 0 ? '上移' : '下移')); move.disabled = index + delta < 0 || index + delta >= order.length; row.append(move);
          if (focusId === id && direction === delta) queueMicrotask(() => {
            if (active() && move.isConnected) { if (!move.disabled) move.focus(); else row.querySelector('button:not(:disabled)')?.focus(); }
          });
        }); node.append(row);
      });
      const end = make('div', '拖到这里放在最后'); end.className = 'target'; dropTarget(end, '__end'); node.append(end);
      node.append(button('检查答案', () => answer(order.length === data.correctOrder.length && order.every((id, index) => id === data.correctOrder[index]))));
      status(node, reset);
    }`

const classifyBody = String.raw`
    function applyDrop(itemId, target) {
      if (!active() || !data.items.some(item => item.id === itemId) || !data.groups.includes(target)) return;
      assignments[itemId] = target; selected = ''; feedback = '已匹配：' + data.items.find(item => item.id === itemId).text + ' → ' + target;
      scope.events.emit('interaction.change', { mode: data.mode, itemId, target }); render();
    }
    function render() {
      if (!active()) return;
      const node = shell('.teaching-interaction .targets{display:flex;flex-wrap:wrap;gap:12px;margin:12px 0}.teaching-interaction .target{min-width:140px;min-height:70px;padding:12px;border:2px dashed #64748b;border-radius:12px}.teaching-interaction [data-drag-item]{cursor:grab}.teaching-interaction [data-dragging]{opacity:.55}.teaching-interaction button[aria-pressed=true]{background:#dbeafe;border-color:#2563eb}');
      node.append(make('p', '拖动项目到目标；也可以先选择项目，再选择目标。'));
      data.items.forEach(item => {
        const choice = button(item.text + (assignments[item.id] ? ' → ' + assignments[item.id] : ''), () => { selected = item.id; feedback = '已选：' + item.text; });
        choice.setAttribute('aria-pressed', String(selected === item.id)); draggable(choice, item.id); node.append(choice);
      });
      const targets = make('div'); targets.className = 'targets';
      data.groups.forEach(group => {
        const target = make('div'); target.className = 'target'; dropTarget(target, group);
        target.append(button(group, () => { if (selected) applyDrop(selected, group); }));
        target.append(make('p', data.items.filter(item => assignments[item.id] === group).map(item => item.text).join('、') || '放到这里')); targets.append(target);
      }); node.append(targets);
      node.append(button('检查答案', () => answer(data.items.every(item => assignments[item.id] === item.group)))); status(node, reset);
    }`

const variableBody = String.raw`
    let value = 0, variableView = null, off = () => {};
    const variableKey = () => current.stateBindings?.value || 'component:' + instance.id + ':value';
    function reset(resetVariable = true) {
      const retained = resetVariable ? undefined : scope.state.get(variableKey());
      value = clamp(typeof retained === 'number' && Number.isFinite(retained) ? retained : data.value, data.min, data.max);
      feedback = ''; scope.state.set(progressKey, 0); scope.state.set(variableKey(), value);
    }
    function variableChanged(emit = true) {
      const multiplier = data.multiplier ?? 1, result = precision(value * multiplier), normalized = (value - data.min) / (data.max - data.min);
      const scale = Math.min(440 / Math.max(Math.abs(data.min), Math.abs(data.max), 1), 120 / Math.max(Math.abs(multiplier), 1));
      if (variableView) {
        variableView.input.value = String(value); variableView.current.textContent = value + ' ' + (data.unit || ''); variableView.result.textContent = result + ' ' + (data.resultUnit || '');
        variableView.shape.setAttribute('width', String(Math.abs(value) * scale)); variableView.shape.setAttribute('height', String(Math.abs(multiplier) * scale));
        variableView.caption.textContent = (data.resultLabel || '结果') + ' = ' + value + ' × ' + multiplier + ' = ' + result;
      }
      if (emit) { scope.state.set(variableKey(), value); scope.events.emit('variable.change', { value, result, progress: normalized, stateKey: variableKey() }); }
    }
    function connect() {
      off(); off = current.stateBindings?.value ? scope.state.subscribe(variableKey(), next => {
        if (typeof next === 'number' && Number.isFinite(next)) { value = clamp(next, data.min, data.max); variableChanged(false); }
      }) : () => {};
    }
    function render() {
      if (!active()) return;
      const node = shell('.teaching-interaction input[type=range]{width:min(100%,560px)}.teaching-interaction svg{display:block;width:min(100%,600px);height:160px}');
      const label = make('label', data.variableLabel || '变量'), input = make('input');
      input.type = 'range'; input.min = String(data.min); input.max = String(data.max); input.step = String(data.step); input.value = String(value); input.setAttribute('aria-label', data.variableLabel || '变量');
      const output = make('output'), result = make('output'); output.dataset.variableValue = ''; result.dataset.variableResult = ''; label.append(input, output);
      node.append(label, make('p', (data.resultLabel || '结果') + '：'), result);
      const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('viewBox', '0 0 520 160'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', (data.variableLabel || '变量') + '与' + (data.resultLabel || '结果') + '联动图形');
      const shape = doc.createElementNS('http://www.w3.org/2000/svg', 'rect'); shape.dataset.variableShape = '';
      for (const [key, value] of Object.entries({ x: '20', y: '20', height: '100', rx: '4', fill: '#2563eb' })) shape.setAttribute(key, value);
      svg.append(shape); const caption = make('p'); node.append(svg, caption);
      variableView = { input, current: output, result, shape, caption };
      input.addEventListener('input', () => { if (active()) { value = precision(Number(input.value)); variableChanged(); } });
      variableChanged(false); status(node, () => { reset(); variableChanged(); });
    }`

function backgroundSource(): string {
  return `import { parseRecipeData, clamp } from '${RECIPE_SUPPORT_IMPORT}';
export default { mount({ root, instance, scope }) {
  if (!root) throw new Error('背景需要内容根元素');
  const doc = root.ownerDocument; let current = instance, data = parseRecipeData(instance.data, 'background'), disposed = false, playing = true, bindings = [], background;
  const make = (tag, text) => { const node = doc.createElement(tag); if (text !== undefined) node.textContent = String(text); return node; };
  const active = () => !disposed && scope.isActive();
  function paint(strength = data.intensity ?? .3) {
    if (!background || !active()) return;
    const intensity = clamp(Number.isFinite(Number(strength)) ? Number(strength) : data.intensity ?? .3);
    const base = 'linear-gradient(135deg,' + (data.colorStart || '#dbeafe') + ',' + (data.colorEnd || '#f8fafc') + ')';
    background.style.backgroundImage = data.pattern === 'grid' ? 'linear-gradient(transparent 95%,rgba(30,64,175,' + intensity / 3 + ') 95%),linear-gradient(90deg,transparent 95%,rgba(30,64,175,' + intensity / 3 + ') 95%),' + base : data.pattern === 'dots' ? 'radial-gradient(rgba(30,64,175,' + intensity / 2 + ') 1px,transparent 1.5px),' + base : base;
    background.style.backgroundSize = data.pattern === 'grid' ? '36px 36px,36px 36px,100% 100%' : data.pattern === 'dots' ? '22px 22px,100% 100%' : '100% 100%';
    background.style.setProperty('--background-travel', intensity * 36 + 'px'); background.style.setProperty('--background-duration', 20 - intensity * 12 + 's');
    background.style.animationPlayState = playing && data.dynamic && intensity > 0 ? 'running' : 'paused'; background.dataset.backgroundIntensity = String(intensity);
  }
  function connect() {
    bindings.forEach(off => off()); bindings = []; const key = current.stateBindings?.intensity;
    if (key) { bindings.push(scope.state.subscribe(key, next => paint(Number(next)))); const existing = scope.state.get(key); if (existing !== undefined) paint(Number(existing)); }
    if (data.eventName) bindings.push(scope.events.subscribe(data.eventName, payload => {
      const strength = typeof payload === 'number' ? payload : payload && typeof payload === 'object' ? payload.intensity ?? payload.progress ?? (typeof payload.correct === 'boolean' ? Number(payload.correct) : undefined) : undefined;
      if (strength !== undefined) paint(Number(strength));
    }));
  }
  function render() {
    const style = make('style', '.recipe-background{width:100%;height:100%;pointer-events:none;position:relative;overflow:hidden;background-position:center}.recipe-background.dynamic:after{content:"";position:absolute;inset:-40px;background:radial-gradient(ellipse at 30% 25%,rgba(255,255,255,.8),transparent 65%);animation:recipe-background-drift var(--background-duration,16s) ease-in-out infinite alternate;animation-play-state:inherit;pointer-events:none}@keyframes recipe-background-drift{from{transform:translate(calc(-1 * var(--background-travel,12px)),-8px)}to{transform:translate(var(--background-travel,12px),12px)}}@media(prefers-reduced-motion:reduce){.recipe-background.dynamic:after{animation:none}}');
    background = make('div'); background.className = 'recipe-background' + (data.dynamic ? ' dynamic' : ''); background.setAttribute('aria-hidden', 'true');
    root.style.pointerEvents = 'none'; root.replaceChildren(style, background); paint();
  }
  const offPlaying = scope.events.subscribe('__runtime.playing', next => { playing = next === true; if (background) paint(Number(background.dataset.backgroundIntensity)); });
  const dispose = () => { if (disposed) return; disposed = true; bindings.forEach(off => off()); offPlaying(); root.style.pointerEvents = ''; root.replaceChildren(); };
  scope.cleanup(dispose); render(); connect();
  return { update(next) { const nextData = parseRecipeData(next.data, 'background'); current = next; data = nextData; render(); connect(); }, dispose };
} };`
}

function choiceObject(legacyAnswer = false): string {
  return interactiveObject('choice',
    legacyAnswer ? stableChoiceBody.replace("if (emit) scope.events.emit('choice.change', next);", "if (emit && next.submitted) scope.events.emit('answer', { correct: next.correct, progress: next.progress });") : stableChoiceBody,
    'restore(); render();',
    `if (nextData.contractVersion !== 3) throw new Error('data.contractVersion 应为当前选择题源码对应的 3；请修改该字段或同步修改组件源码。');
      const incompatible = nextData.selectionMode !== data.selectionMode || [...chosen].some(id => !nextData.options.some(option => option.id === id));
      current = next; data = nextData; if (incompatible) { chosen = new Set(); submitted = false; } retain(); render();`)
}

/** Passive layout can mount the built-in choice without loading an author module. */
export function builtinChoiceExpression(): string {
  return `((parseRecipeData) => (${choiceObject()}))(${parseRecipeData.toString()})`
}

export function recipeRuntimeSource(mechanism: RecipeMechanism, canonicalChoice = false, legacyAnswer = false): string {
  if (mechanism === 'choice' && canonicalChoice) return interactiveModule(choiceObject(legacyAnswer))
  if (mechanism === 'background') return backgroundSource()
  if (mechanism === 'choice') return interactiveSource(mechanism, choiceBody, 'reset(); render();', 'current = next; data = nextData; reset(); render();')
  if (mechanism === 'reveal') return interactiveSource(mechanism, revealBody, "reset(); render(); offEnter = interactions?.subscribeTrigger({type:'scene.enter'}, () => { if (active()) { reset(); render(); } }) || (() => {});", 'current = next; data = nextData; reset(); render();', 'offEnter();')
  if (mechanism === 'variable') return interactiveSource(mechanism, variableBody, 'reset(false); render(); connect();', 'const resetVariable = nextData.value !== data.value || next.stateBindings?.value !== current.stateBindings?.value; current = next; data = nextData; reset(resetVariable); render(); connect();', 'off();')
  const initialize = "root.addEventListener('pointerdown', pointerDown); doc.addEventListener('pointermove', pointerMove, {passive:false}); doc.addEventListener('pointerup', pointerEnd); doc.addEventListener('pointercancel', pointerEnd); reset(); render();"
  const cleanup = "root.removeEventListener('pointerdown', pointerDown); doc.removeEventListener('pointermove', pointerMove); doc.removeEventListener('pointerup', pointerEnd); doc.removeEventListener('pointercancel', pointerEnd); pointer = null;"
  return interactiveSource(mechanism, dragBody + (mechanism === 'sort' ? sortBody : classifyBody), initialize, 'current = next; data = nextData; reset(); render();', cleanup)
}
