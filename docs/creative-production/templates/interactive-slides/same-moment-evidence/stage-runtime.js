(() => {
  const get = id => document.getElementById(id);
  const stage = get('stage');
  const image = get('image');
  const finder = get('finder');
  const crop = get('crop');
  const view = get('view');
  const fold = get('fold');
  const status = get('status');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const navigation = [...document.querySelectorAll('[data-section]')];
  const context = image.getContext('2d');
  const crops = [];
  const visited = new Map();
  const region = { x: .57, y: .43, width: .26, height: .29 };
  const noTransition = { effect: 'none' };
  let nav;
  let page = 'compare';
  let endpoint = chapters.compare.endpoints[0];
  let camera = endpoint.view;
  let busy = false;
  let pointer;

  function draw() {
    const w = image.width, h = image.height;
    const time = endpoint?.moment ?? 1;
    const interpolate = (a, b) => a + (b - a) * camera;
    const lightX = interpolate(488, 590) + (time - 1) * 156;
    const lightY = interpolate(192, 209) + (time - 1) * 14;
    const railX = interpolate(487, 442);
    const backdrop = context.createLinearGradient(0, 0, w, h);
    backdrop.addColorStop(0, '#0c201d');
    backdrop.addColorStop(.56, '#3b6153');
    backdrop.addColorStop(1, '#132e2b');
    context.fillStyle = backdrop;
    context.fillRect(0, 0, w, h);

    const wash = context.createRadialGradient(550, 200, 10, 550, 200, 620);
    wash.addColorStop(0, '#e3e9ad4a');
    wash.addColorStop(1, '#10242100');
    context.fillStyle = wash;
    context.fillRect(0, 0, w, h);
    context.save();
    context.strokeStyle = '#aabb9b4f';
    context.lineWidth = 1;
    for (let line = 93; line < h; line += 31) {
      context.beginPath();
      context.moveTo(0, line + 39 * camera);
      context.lineTo(w, line - 44 * camera);
      context.stroke();
    }
    context.strokeStyle = '#dbe7bb8c';
    context.setLineDash([3, 7]);
    context.beginPath();
    context.moveTo(railX, 85);
    context.lineTo(railX, 380);
    context.stroke();
    context.setLineDash([]);
    context.fillStyle = '#c7d8b3';
    context.font = '18px sans-serif';
    context.fillText('参照标尺', railX - 38, 73);
    for (let tick = 96; tick < 380; tick += 24) context.fillRect(railX - 8, tick, 16, 1);
    context.restore();

    context.save();
    context.shadowColor = '#ffeeac';
    context.shadowBlur = 37;
    context.fillStyle = '#fff4cb';
    context.beginPath();
    context.ellipse(lightX, lightY, 15, 19, -.42, 0, Math.PI * 2);
    context.fill();
    context.restore();

    const frame = context.createLinearGradient(0, 0, 0, h);
    frame.addColorStop(0, '#091715');
    frame.addColorStop(.50, '#354c42');
    frame.addColorStop(1, '#132824');
    context.fillStyle = frame;
    context.strokeStyle = '#91a08c';
    context.lineWidth = 2;
    const edge = interpolate(462, 104);
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(edge + 92, 0);
    context.quadraticCurveTo(edge - 36, h * .48, edge + 20, h);
    context.lineTo(0, h);
    context.closePath();
    context.fill();
    context.stroke();
    context.fillStyle = '#c0d6c0';
    context.font = '16px sans-serif';
    context.fillText('视角模型', 29, h - 27);
    context.fillText('◇', w - 47, 37);
  }

  function placeCrop(x, y) {
    const clamp = (n, size) => Math.max(size / 2, Math.min(1 - size / 2, n));
    region.x = clamp(x, region.width);
    region.y = clamp(y, region.height);
    crop.style.left = `${region.x * 100}%`;
    crop.style.top = `${region.y * 100}%`;
  }

  function paintCamera(amount) {
    camera = amount;
    view.value = String(Math.round(amount * 100));
    stage.dataset.view = String(amount);
    draw();
  }

  function preferredChapter() {
    const id = nav?.readLocation();
    return Object.keys(chapters).find(key => chapters[key].sceneId === id) ?? page;
  }

  function currentEndpoint(chapter) {
    const active = nav?.read();
    const config = chapters[chapter];
    const scene = active?.scenes.find(item => item.id === config.sceneId);
    const named = scene?.targets.filter(target => target.kind === 'state');
    const index = (active?.progress?.stepIndex ?? 0) - 1;
    const id = named?.[index]?.action.targetStateId;
    return config.endpoints.find(state => state.stateId === id) ?? config.endpoints.find(state => state.key === config.default);
  }

  function redrawArchive() {
    get('empty').hidden = crops.length !== 0;
    get('cards').replaceChildren(...crops.map(entry => {
      const item = document.createElement('button');
      item.dataset.crop = String(entry.id);
      const title = document.createElement('span');
      title.textContent = `${entry.clock} · ${entry.title}`;
      const subtitle = document.createElement('small');
      subtitle.textContent = '恢复这一帧的取景位置';
      item.append(entry.preview, title, subtitle);
      item.addEventListener('click', () => go(entry.page, entry));
      return item;
    }));
  }

  function reflectHost() {
    const next = preferredChapter();
    const selected = currentEndpoint(next);
    const changed = next !== page || selected !== endpoint;
    page = next;
    endpoint = selected;
    stage.dataset.scene = page;
    stage.dataset.state = selected?.stateId ?? '';
    if (selected) visited.set(page, selected);
    for (const button of navigation) {
      if (button.dataset.section === page) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    }
    get('archive').hidden = page !== 'archive';
    get('controls').hidden = page === 'archive';
    get('compare').hidden = page !== 'compare';
    get('timeline').hidden = page !== 'timeline';
    get('clock').textContent = selected?.clock ?? '本次观察';
    for (const button of document.querySelectorAll('[data-endpoint]')) {
      button.setAttribute('aria-pressed', String(button.dataset.endpoint === selected?.key));
    }
    if (page === 'archive' && changed) {
      redrawArchive();
      status.textContent = `本次已留下 ${crops.length} 张裁片。`;
    } else if (selected && changed) {
      paintCamera(selected.view);
      status.textContent = '拖动白框选择取景范围。';
    }
  }

  async function playFold(enter) {
    if (reduce.matches) return;
    fold.hidden = false;
    const ranges = enter ? [101, 0] : [0, -101];
    const animation = fold.animate(ranges.map(value => ({ transform: `perspective(950px) rotateY(${value}deg)` })), {
      duration: enter ? 298 : 338, easing: 'cubic-bezier(.36,.7,.31,1)', fill: 'forwards'
    });
    await animation.finished;
    fold.style.transform = `perspective(950px) rotateY(${ranges[1]}deg)`;
    animation.cancel();
  }

  async function go(next, restore = null) {
    if (!nav || busy || (next === page && !restore)) return;
    busy = true;
    const paper = next === 'archive' || page === 'archive';
    stage.setAttribute('aria-busy', 'true');
    const selected = restore?.endpoint ?? visited.get(next) ?? chapters[next].endpoints.find(state => state.key === chapters[next].default);
    try {
      if (paper) await playFold(true);
      await nav.execute({ type: 'scene.go', sceneId: chapters[next].sceneId, ...(selected ? { targetStateId: selected.stateId } : {}),
        transition: noTransition });
      reflectHost();
      if (restore && page === restore.page) {
        paintCamera(restore.camera);
        placeCrop(restore.region.x, restore.region.y);
        stage.dataset.restored = String(restore.id);
        status.textContent = `已恢复 ${restore.clock} 的角度与取景位置。`;
      }
      if (paper) await playFold(false);
    } finally {
      fold.hidden = true;
      fold.style.transform = '';
      stage.removeAttribute('aria-busy');
      busy = false;
    }
  }

  async function choose(key) {
    const selected = chapters[page].endpoints.find(state => state.key === key);
    if (!selected || !nav || busy) return;
    if (selected === endpoint) {
      paintCamera(selected.view);
      return;
    }
    await nav.execute({ type: 'scene.go', sceneId: chapters[page].sceneId, targetStateId: selected.stateId, transition: noTransition });
    reflectHost();
  }

  function record() {
    if (!endpoint || busy) return;
    const thumbnail = document.createElement('canvas');
    thumbnail.width = 294;
    thumbnail.height = 165;
    thumbnail.setAttribute('aria-hidden', 'true');
    const x = (region.x - region.width / 2) * image.width;
    const y = (region.y - region.height / 2) * image.height;
    thumbnail.getContext('2d').drawImage(image, x, y, region.width * image.width, region.height * image.height, 0, 0, 294, 165);
    const title = page === 'compare' && camera > 0 && camera < 1 ? `视角 ${Math.round(camera * 100)}%` : endpoint.title;
    crops.push({ id: crops.length + 1, page, endpoint, camera, region: { ...region }, clock: endpoint.clock, title, preview: thumbnail });
    status.textContent = `已留下第 ${crops.length} 张裁片。可到证据回访查看。`;
  }

  function point(event) {
    const r = finder.getBoundingClientRect();
    placeCrop((event.clientX - r.left) / r.width, (event.clientY - r.top) / r.height);
  }

  for (const button of navigation) button.addEventListener('click', () => go(button.dataset.section));
  for (const item of chapters.timeline.endpoints) {
    const button = document.createElement('button');
    button.dataset.endpoint = item.key;
    button.textContent = item.clock;
    button.setAttribute('aria-label', `${item.clock} ${item.title}`);
    get('timeline').append(button);
  }
  for (const button of document.querySelectorAll('[data-endpoint]')) {
    button.addEventListener('click', () => choose(button.dataset.endpoint));
  }
  get('capture').addEventListener('click', record);
  view.addEventListener('input', () => {
    if (busy) return;
    paintCamera(Number(view.value) / 100);
  });
  view.addEventListener('change', () => {
    if (view.value === '0' || view.value === '100') void choose(view.value === '0' ? 'inside' : 'outside');
  });
  finder.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    pointer = event.pointerId;
    finder.setPointerCapture(pointer);
    point(event);
  });
  finder.addEventListener('pointermove', event => { if (pointer === event.pointerId) point(event); });
  finder.addEventListener('lostpointercapture', () => { pointer = undefined; });
  finder.addEventListener('keydown', event => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction) return;
    event.preventDefault();
    placeCrop(region.x + direction[0] * .027, region.y + direction[1] * .027);
  });
  placeCrop(region.x, region.y);
  paintCamera(camera);
  window.courseNavigationReady?.then(controller => {
    nav = controller;
    reflectHost();
    const stop = nav.subscribe(reflectHost);
    addEventListener('pagehide', stop, { once: true });
  });
})();
