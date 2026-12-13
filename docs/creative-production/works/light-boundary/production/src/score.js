function makeOpticalScore() {
  const roots = [146.83, 146.83, 130.81, 146.83, 146.83];
  const colors = { cyan: 587.33, amber: 440, violet: 698.46 };
  const limit = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
  const sample = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
  const frequency = hue => colors[hue] ?? colors.cyan;
  const almostSilent = 0.0001;
  let enabled = false;
  let visible = true;
  let graph;
  let lastUpdate = -Infinity;
  let previous = [];

  function createGraph() {
    const Context = window.AudioContext ?? window.webkitAudioContext;
    if (!Context) return null;
    const audio = new Context();
    const master = new GainNode(audio, { gain: 0 });
    const dry = new GainNode(audio);
    const space = new GainNode(audio, { gain: 0.2 });
    const limiter = new DynamicsCompressorNode(audio, { threshold: -22, knee: 18, ratio: 4, attack: 0.006, release: 0.27 });
    const airDamping = new BiquadFilterNode(audio, { type: 'lowpass', frequency: 3200, Q: 0.3 });
    const chamber = new ConvolverNode(audio);
    let seed = 59092;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed / 4294967296) * 2 - 1;
    };

    // The first reflections arrive at different times in each ear, before the room tail.
    const impulse = audio.createBuffer(2, Math.ceil(audio.sampleRate * 1.44), audio.sampleRate);
    for (let channel = 0; channel < 2; channel += 1) {
      const data = impulse.getChannelData(channel);
      let smear = 0;
      for (let index = 0; index < data.length; index += 1) {
        const t = index / audio.sampleRate;
        smear = smear * 0.56 + random() * 0.44;
        data[index] = smear * (1 - Math.exp(-t * 125)) * Math.exp(-t * 5.5) * 0.15;
      }
      for (const [time, weight] of [[0.018, 0.56], [0.039, -0.29], [0.074, 0.13]]) {
        data[Math.round((time + channel * 0.008) * audio.sampleRate)] += weight;
      }
    }
    chamber.buffer = impulse;
    dry.connect(limiter);
    space.connect(airDamping).connect(chamber).connect(limiter);
    limiter.connect(master).connect(audio.destination);

    const noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * 2.7), audio.sampleRate);
    const air = noise.getChannelData(0);
    let pressure = 0;
    for (let index = 0; index < air.length; index += 1) {
      pressure = pressure * 0.9 + random() * 0.1;
      air[index] = 0.45 * random() + 1.25 * pressure;
    }

    const instrument = (type, pitch) => {
      const voice = new OscillatorNode(audio, { type, frequency: pitch });
      const volume = new GainNode(audio, { gain: 0 });
      voice.connect(volume).connect(dry);
      voice.start();
      return { pitch: voice.frequency, level: volume.gain };
    };
    const floor = instrument('sine', roots[0]);
    const glass = instrument('triangle', roots[0] * 2);
    const haze = new GainNode(audio, { gain: 0 });
    const hazePan = new StereoPannerNode(audio);
    const hazeFilter = new BiquadFilterNode(audio, { type: 'bandpass', frequency: 850, Q: 0.78 });
    const particles = new AudioBufferSourceNode(audio, { buffer: noise, loop: true });
    particles.connect(hazeFilter).connect(haze).connect(hazePan).connect(dry);
    particles.start();
    return { audio, master: master.gain, dry, space, floor, glass, haze: haze.gain,
      hazePitch: hazeFilter.frequency, hazePosition: hazePan.pan, noise };
  }

  function audible() {
    return Boolean(enabled && visible && !document.hidden && graph?.audio.state === 'running');
  }

  function fadeMaster() {
    if (graph) graph.master.setTargetAtTime(audible() ? 0.68 : 0, graph.audio.currentTime, 0.023);
  }

  async function setEnabled(value) {
    enabled = Boolean(value);
    if (!enabled) {
      fadeMaster();
      return false;
    }
    try {
      if (!graph) {
        graph = createGraph();
        if (!graph) {
          enabled = false;
          return false;
        }
        document.addEventListener('visibilitychange', fadeMaster);
        graph.audio.addEventListener('statechange', fadeMaster);
      }
      if (graph.audio.state !== 'running') await graph.audio.resume();
    } catch {
      enabled = false;
      return false;
    }
    fadeMaster();
    return enabled && graph.audio.state === 'running';
  }

  function setVisible(value) {
    const next = Boolean(value);
    if (visible === next) return;
    visible = next;
    fadeMaster();
    lastUpdate = -Infinity;
  }

  function update({ stage, leak, power, angle }) {
    if (!audible()) return;
    const now = graph.audio.currentTime;
    if (now - lastUpdate < 0.05) return;
    lastUpdate = now;
    const phase = limit(Math.round(sample(stage)), 0, 4);
    const spill = phase === 4 ? 0 : Math.round(limit(sample(leak)) * 200) / 200;
    const receiver = Math.round(limit(sample(power)) * 200) / 200;
    const direction = Math.round(limit(sample(angle) / 68, -1, 1) * 136) / 136;
    const values = [phase, spill, receiver, direction];
    if (values.every((value, index) => value === previous[index])) return;
    previous = values;
    const root = roots[phase];
    graph.floor.pitch.setTargetAtTime(root + Math.abs(direction) * 8, now, 0.16);
    graph.floor.level.setTargetAtTime(0.019 + (1 - spill) * 0.015, now, 0.23);
    graph.glass.pitch.setTargetAtTime(root * (phase === 4 ? 3 : 2) + direction * 17, now, 0.14);
    graph.glass.level.setTargetAtTime(0.005 + (1 - spill) * 0.018 + receiver * 0.014, now, 0.11);
    graph.haze.setTargetAtTime(0.008 + 0.058 * spill, now, 0.11);
    graph.hazePitch.setTargetAtTime(540 + spill * 1280 + Math.abs(direction) * 270, now, 0.12);
    graph.hazePosition.setTargetAtTime(direction * 0.67, now, 0.16);
  }

  function transmit(source, { peak, start, attack, duration, pan, send }) {
    const { audio, dry, space } = graph;
    const level = new GainNode(audio, { gain: almostSilent });
    const position = new StereoPannerNode(audio, { pan });
    const reflection = new GainNode(audio, { gain: send });
    source.connect(level).connect(position).connect(dry);
    position.connect(reflection).connect(space);
    level.gain.setValueAtTime(almostSilent, start);
    level.gain.exponentialRampToValueAtTime(Math.max(almostSilent, peak), start + attack);
    level.gain.exponentialRampToValueAtTime(almostSilent, start + duration);
    return () => {
      source.disconnect();
      level.disconnect();
      position.disconnect();
      reflection.disconnect();
    };
  }

  function tone({ pitch, finish = pitch, peak, start, attack = 0.015, duration, pan = 0, send = 0.5, type = 'sine' }) {
    const oscillator = new OscillatorNode(graph.audio, { type, frequency: pitch });
    oscillator.frequency.setValueAtTime(pitch, start);
    oscillator.frequency.exponentialRampToValueAtTime(finish, start + duration * 0.68);
    oscillator.onended = transmit(oscillator, { peak, start, attack, duration, pan, send });
    oscillator.start(start);
    oscillator.stop(start + duration + 0.02);
  }

  function breath({ pitch, finish = pitch, peak, start, attack, duration, pan = 0, send = 0.55, q = 0.8 }) {
    const noise = new AudioBufferSourceNode(graph.audio, { buffer: graph.noise });
    const filter = new BiquadFilterNode(graph.audio, { type: 'bandpass', frequency: pitch, Q: q });
    filter.frequency.setValueAtTime(pitch, start);
    filter.frequency.exponentialRampToValueAtTime(finish, start + duration * 0.9);
    noise.connect(filter);
    const disconnect = transmit(filter, { peak, start, attack, duration, pan, send });
    noise.onended = () => { noise.disconnect(); disconnect(); };
    noise.start(start);
    noise.stop(start + duration + 0.02);
  }

  function fire(hue) {
    if (!audible()) return;
    const start = graph.audio.currentTime;
    const pitch = frequency(hue);
    tone({ pitch: pitch * 1.6, finish: pitch * 0.84, peak: 0.058, start, attack: 0.008, duration: 0.26, pan: -0.72, type: 'triangle' });
    tone({ pitch: pitch / 4, finish: pitch / 5, peak: 0.063, start, attack: 0.006, duration: 0.17, pan: -0.65 });
    breath({ pitch: 2180, finish: 870, peak: 0.091, start, attack: 0.002, duration: 0.09, pan: -0.72 });
  }

  function contact({ x, power, kind, hue }) {
    if (!audible() || sample(power) < 0.025) return;
    const start = graph.audio.currentTime;
    const pan = limit((sample(x, 770) - 770) / 665, -0.82, 0.82);
    const energy = Math.sqrt(limit(power));
    const pitch = frequency(hue) * (1.2 + 0.17 * pan);
    if (kind === 'blocked') {
      tone({ pitch: 172, finish: 79, peak: 0.076 * energy, start, attack: 0.004, duration: 0.21, pan });
      breath({ pitch: 530, finish: 240, peak: 0.12 * energy, start, attack: 0.002, duration: 0.14, pan });
      return;
    }
    if (kind === 'split' || kind === 'water' || kind === 'escape') {
      tone({ pitch, finish: pitch * 0.73, peak: 0.026 * energy, start, attack: 0.008, duration: 0.21, pan });
      breath({ pitch: 2880, finish: 940, peak: 0.12 * energy, start, attack: 0.012, duration: 0.32, pan });
      return;
    }
    tone({ pitch, finish: pitch * 0.994, peak: 0.055 * energy, start, attack: 0.003, duration: 0.24, pan, send: 0.79 });
    tone({ pitch: pitch * 2.37, peak: 0.028 * energy, start, attack: 0.002, duration: 0.097, pan, send: 0.72 });
  }

  function hit({ power, hue }) {
    if (!audible()) return;
    const start = graph.audio.currentTime;
    const strength = Math.sqrt(limit(sample(power, 1)));
    const pitch = frequency(hue);
    for (const [ratio, delay, peak, duration] of [[0.5, 0, 0.082, 0.75], [1, 0.037, 0.075, 0.97], [2, 0.098, 0.027, 0.79], [2.37, 0, 0.019, 0.32]]) {
      tone({ pitch: pitch * ratio, peak: peak * strength, start: start + delay, attack: 0.022, duration, pan: 0.73 - delay * 2, send: 0.8 });
    }
    breath({ pitch: 1480, finish: 820, peak: 0.085 * strength, start, attack: 0.018, duration: 0.41, pan: 0.78, q: 1.1 });
  }

  function flood() {
    if (!audible()) return;
    const start = graph.audio.currentTime;
    breath({ pitch: 840, finish: 450, peak: 0.18, start, attack: 0.17, duration: 1.39, pan: -0.46, q: 1.5 });
    breath({ pitch: 530, finish: 1390, peak: 0.1, start: start + 0.3, attack: 0.25, duration: 1.1, pan: 0.46, q: 2 });
    tone({ pitch: 151, finish: 88, peak: 0.055, start: start + 0.4, attack: 0.09, duration: 0.83, pan: 0.24 });
  }

  function develop() {
    if (!audible()) return;
    const start = graph.audio.currentTime;
    breath({ pitch: 540, finish: 1640, peak: 0.094, start, attack: 0.57, duration: 2.52, q: 1.6 });
    const notes = [[146.83, 0, -0.34], [220, 0.27, 0.33], [349.23, 0.63, -0.47], [440, 0.98, 0.43], [587.33, 1.43, 0]];
    for (const [pitch, delay, pan] of notes) {
      tone({ pitch: pitch * 0.995, finish: pitch, peak: 0.07, start: start + delay, attack: 0.14, duration: 1.75, pan, send: 0.92 });
    }
  }

  return { setEnabled, update, fire, contact, hit, flood, develop, setVisible };
}
