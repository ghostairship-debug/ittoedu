(() => {
  const stage = window.EarthStagePort;
  const layout = window.earthriseSlideIds;
  const states = window.earthriseSceneStates;
  const camera = document.querySelector('#camera');
  const curtain = document.querySelector('#motion-lid');
  const fold = document.querySelector('#motion-paper');
  const ticket = document.querySelector('#motion-ticket');
  const foldEdge = document.querySelector('#motion-edge');
  const layers = [...curtain.children];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const lookup = new Map(Object.entries(layout).map(([key, id]) => [id, key]));
  const none = { effect: 'none' };
  let request;
  let stateRequest;
  let renderedEndpoint = null;
  let nav;
  let unsubscribe;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const spring = (progress) => 1 - (1 - progress) ** 3;

  function location() {
    return lookup.get(nav?.readLocation());
  }

  function officialEndpoint(key) {
    const config = states[key];
    if (!config) return null;
    const active = nav?.read();
    const targets = active?.scenes.find(scene => scene.id === layout[key])?.targets ?? [];
    const named = targets.filter(target => target.kind === 'state');
    const target = named[Math.max(-1, (active?.progress?.stepIndex ?? 0) - 1)];
    const actualId = target?.action.targetStateId ?? target?.id;
    return Object.keys(config.endpoints).find(endpoint => config.endpoints[endpoint].stateId === actualId)
      ?? config.initial;
  }

  function actionFor(key, endpoint) {
    const targetStateId = states[key]?.endpoints[endpoint]?.stateId;
    return { type: 'scene.go', sceneId: layout[key], ...(targetStateId ? { targetStateId } : {}), transition: none };
  }

  function preferredEndpoint(next, options) {
    if (next === 'field' && options.restore) return options.restore.kind;
    if (next === 'roll' && stage.current() === 'photo') return '4224';
    return states[next]?.initial ?? null;
  }

  function paint(key, endpoint, options = {}) {
    const crossed = stage.current() !== key;
    if (crossed) stage.render(key, { ...options, focus: false, direct: true });
    if (crossed || renderedEndpoint !== endpoint || options.restore || options.force) {
      stage.setEndpoint(endpoint, { ...options, animate: !crossed });
      renderedEndpoint = endpoint;
    }
  }

  function layoutFilm(type, phase) {
    camera.dataset.earthMotion = type;
    camera.dataset.earthPhase = phase;
  }

  function endMotion() {
    curtain.hidden = true;
    fold.hidden = true;
    ticket.hidden = true;
    foldEdge.hidden = true;
    camera.removeAttribute('aria-busy');
    camera.dataset.earthMotion = 'idle';
    camera.dataset.earthPhase = 'rest';
    stage.plot.style.transform = '';
    delete stage.plot.dataset.underMotion;
    for (const layer of layers) layer.style.transform = '';
  }

  function animate(length, paint, signal) {
    if (signal.aborted) return Promise.resolve(false);
    if (reduced.matches) {
      paint(1);
      return Promise.resolve(true);
    }
    const origin = performance.now();
    return new Promise(resolve => {
      let frame;
      const stop = () => {
        cancelAnimationFrame(frame);
        signal.removeEventListener('abort', stop);
        resolve(false);
      };
      const update = (now) => {
        const value = clamp((now - origin) / length, 0, 1);
        paint(spring(value), value);
        if (value < 1) {
          frame = requestAnimationFrame(update);
          return;
        }
        signal.removeEventListener('abort', stop);
        resolve(true);
      };
      signal.addEventListener('abort', stop, { once: true });
      frame = requestAnimationFrame(update);
    });
  }

  function openIris(amount, material) {
    const [a, b] = layers;
    if (material === 'window') {
      a.style.transform = 'translateX(' + (-103 * (1 - amount)) + '%)';
      b.style.transform = 'translateX(' + (103 * (1 - amount)) + '%)';
      foldEdge.hidden = false;
      foldEdge.style.transform = 'translateX(' + (95 - 133 * amount) + '%) skewX(-7deg)';
      return;
    }
    a.style.transform = 'translateY(' + (-104 * (1 - amount)) + '%)';
    b.style.transform = 'translateY(' + (104 * (1 - amount)) + '%)';
  }

  function previewTicket(kind) {
    const proof = stage.evidence();
    const canvas = ticket.querySelector('canvas');
    ticket.classList.toggle('has-proof', Boolean(proof));
    canvas.hidden = !proof;
    ticket.querySelector('img').hidden = Boolean(proof);
    if (proof) stage.drawCrop(canvas, proof);
    ticket.hidden = false;
    ticket.dataset.role = kind;
  }

  function ticketAt(progress, direction) {
    const toward = direction === 'rewind' ? 1 - progress : progress;
    const x = 0.13 + 0.49 * toward;
    const y = 0.69 - .46 * Math.sin(toward * 1.48);
    const scale = 0.42 + 0.84 * Math.sin(toward * 2);
    ticket.style.left = x * 100 + '%';
    ticket.style.top = y * 100 + '%';
    ticket.style.transform = 'translate(-50%, -50%) perspective(780px) rotateX(' + (-13 * (1 - toward))
      + 'deg) rotateZ(' + (-14 + toward * 18) + 'deg) scale(' + scale + ')';
  }

  function transition(from, to, options) {
    if (to === 'photo') return 'expose';
    if (to === 'archive') return 'archive';
    if (to === 'field' && options?.restore) return 'rewind';
    if (from === 'field' && to === 'roll') return 'proof';
    if ((from === 'start' && to === 'field') || to === 'field') return 'window';
    return 'expose';
  }

  async function cover(kind, signal) {
    if (kind === 'archive') {
      fold.hidden = false;
      window.drawEarthrisePaper(fold, 1);
      return animate(565, progress => window.drawEarthrisePaper(fold, 1 - .78 * progress), signal);
    }
    if (kind === 'proof' || kind === 'rewind') {
      previewTicket(kind);
      return animate(520, progress => {
        ticketAt(progress * .76, kind);
        // Only the optical surface moves. Author-editable text and controls stay outside it.
        stage.plot.style.transform = 'scale(' + (1 + progress * .052) + ')';
      }, signal);
    }
    curtain.hidden = false;
    curtain.dataset.material = kind;
    openIris(0, kind);
    const length = kind === 'window' ? 490 : 340;
    return animate(length, progress => {
      openIris(progress, kind);
      stage.plot.style.transform = 'scale(' + (1 + progress * .11) + ') translateX(' + (kind === 'window' ? progress * 3 : 0) + '%)';
    }, signal);
  }

  async function uncover(kind, signal) {
    stage.plot.style.transform = '';
    if (kind === 'archive') {
      return animate(490, progress => window.drawEarthrisePaper(fold, .22 * (1 - progress)), signal);
    }
    if (kind === 'proof' || kind === 'rewind') {
      return animate(590, (progress) => {
        ticketAt(.76 + progress * .24, kind);
        ticket.style.opacity = String(1 - progress * progress);
      }, signal);
    }
    return animate(kind === 'window' ? 560 : 560, (progress) => openIris(1 - progress, kind), signal);
  }

  function sync() {
    const formal = location();
    if (!formal || (request && formal === request.next)) return;
    if (formal === stage.current()) {
      if (!stateRequest) paint(formal, officialEndpoint(formal));
      return;
    }
    stateRequest?.abort();
    stateRequest = null;
    request?.controller.abort();
    request = null;
    endMotion();
    paint(formal, officialEndpoint(formal));
  }

  async function endpoint(wanted, options = {}) {
    const key = stage.current();
    if (!states[key]?.endpoints[wanted] || request) return false;
    if (!nav) {
      if (window.courseNavigationReady) return false;
      paint(key, wanted, options);
      return true;
    }
    stateRequest?.abort();
    const alreadyThere = officialEndpoint(key) === wanted;
    if (alreadyThere) {
      stateRequest = null;
      paint(key, wanted, options);
      return true;
    }
    const controller = new AbortController();
    stateRequest = controller;
    try {
      await nav.execute(actionFor(key, wanted), controller.signal);
      if (controller.signal.aborted || location() !== key) return false;
      const selected = officialEndpoint(key);
      paint(key, selected, { ...(selected === wanted ? options : {}), force: selected !== wanted });
      return selected === wanted;
    } finally {
      if (stateRequest === controller) stateRequest = null;
    }
  }

  async function go(next, options = {}) {
    const targetEndpoint = preferredEndpoint(next, options);
    if (next === stage.current()) {
      if (options.restore) return endpoint(targetEndpoint, options);
      return true;
    }
    if (request) return false;
    if (!nav) {
      if (window.courseNavigationReady) return false;
      paint(next, targetEndpoint, options);
      return true;
    }
    const controller = new AbortController();
    const { signal } = controller;
    request = { next, controller };
    stateRequest?.abort();
    stateRequest = null;
    const kind = transition(stage.current(), next, options);
    const draw = !reduced.matches;
    try {
      camera.setAttribute('aria-busy', 'true');
      layoutFilm(kind, 'cover');
      ticket.style.opacity = '1';
      if (draw && !await cover(kind, signal)) return false;
      layoutFilm(kind, 'commit');
      const changed = await nav.execute(actionFor(next, targetEndpoint), signal);
      if (!changed || signal.aborted || location() !== next) return false;
      const selected = officialEndpoint(next);
      paint(next, selected, selected === targetEndpoint ? options : {});
      stage.plot.dataset.underMotion = kind;
      layoutFilm(kind, 'uncover');
      if (draw) await uncover(kind, signal);
      if (!signal.aborted) stage.focusPrimary();
      return !signal.aborted;
    } finally {
      if (request?.controller === controller) {
        request = null;
        endMotion();
        sync();
      }
    }
  }

  window.EarthSlides = { go, endpoint };
  window.courseNavigationReady?.then(port => {
    nav = port;
    sync();
    unsubscribe = port.subscribe(sync);
  }).catch(() => { endMotion(); });
  addEventListener('pagehide', () => {
    request?.controller.abort();
    stateRequest?.abort();
    unsubscribe?.();
  }, { once: true });
})();
