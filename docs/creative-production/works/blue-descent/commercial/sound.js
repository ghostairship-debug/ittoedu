(function attachDiveSound(global) {
  'use strict';

  // The soundtrack is a quiet, synthetic space, independent of archival media.
  function createWaterLoop(context) {
    const length = Math.round(context.sampleRate * 14);
    const blend = Math.round(context.sampleRate * 0.18);
    const buffer = context.createBuffer(2, length, context.sampleRate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
      let seed = 41681 + channel * 13007;
      let slow = 0;
      let medium = 0;
      let fast = 0;
      const samples = buffer.getChannelData(channel);
      for (let index = 0; index < length; index += 1) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const noise = seed / 2147483648 - 1;
        slow += (noise - slow) * 0.0045;
        medium += (noise - medium) * 0.020;
        fast += (noise - fast) * 0.12;
        samples[index] = Math.tanh(slow * 3.8 + medium * 1.5 + fast * 0.35);
      }
      for (let index = 0; index < blend; index += 1) {
        const offset = length - blend + index;
        const weight = 0.5 - 0.5 * Math.cos(Math.PI * index / (blend - 1));
        samples[offset] = samples[offset] * (1 - weight) + samples[index] * weight;
      }
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopStart = blend / context.sampleRate;
    return source;
  }

  const cues = {
    record: [{ hz: 495, delay: 0, level: 0.09, decay: 0.22 }, { hz: 740, delay: 0.075, level: 0.06, decay: 0.24 }],
    match: [{ hz: 330, delay: 0, level: 0.06, decay: 0.2 }, { hz: 494, delay: 0.064, level: 0.055, decay: 0.31 }],
    lock: [{ hz: 315, delay: 0, level: 0.085, decay: 0.18 }],
  };

  global.createDiveSound = function createDiveSound() {
    const AudioEngine = global.AudioContext || global.webkitAudioContext;
    let context;
    let water;
    let master;
    let presence;
    let submerged;
    let surfaceVolume;
    let deepVolume;
    let depth = 0;
    let enabled = false;
    let finished = false;
    let activation = 0;

    function applyDepth() {
      if (!context) return;
      const now = context.currentTime;
      const surface = 1 - Math.min(depth / 150, 1);
      const distant = Math.min(depth / 1700, 1);
      presence.frequency.setTargetAtTime(330 + 640 * surface, now, 0.11);
      submerged.frequency.setTargetAtTime(175 - 90 * distant, now, 0.23);
      surfaceVolume.gain.setTargetAtTime(0.028 + 0.26 * surface * surface, now, 0.14);
      deepVolume.gain.setTargetAtTime(0.14 + 0.09 * (1 - surface), now, 0.2);
    }

    function makeGraph() {
      context = new AudioEngine();
      master = context.createGain();
      master.gain.value = 0;
      master.connect(context.destination);
      water = createWaterLoop(context);

      presence = context.createBiquadFilter();
      presence.type = 'bandpass';
      presence.Q.value = 0.57;
      surfaceVolume = context.createGain();
      water.connect(presence).connect(surfaceVolume).connect(master);

      submerged = context.createBiquadFilter();
      submerged.type = 'lowpass';
      submerged.Q.value = 0.55;
      deepVolume = context.createGain();
      water.connect(submerged).connect(deepVolume).connect(master);

      applyDepth();
      water.start();
    }

    return {
      async setEnabled(on) {
        if (!AudioEngine || finished) return false;
        const request = ++activation;
        enabled = false;
        if (!on) {
          if (context) master.gain.setTargetAtTime(0, context.currentTime, 0.055);
          return false;
        }
        if (!context) makeGraph();
        try { await context.resume(); } catch { return false; }
        if (finished || request !== activation || context.state !== 'running') return false;
        master.gain.setTargetAtTime(0.32, context.currentTime, 0.13);
        enabled = true;
        return true;
      },
      setDepth(value) {
        if (!Number.isFinite(value)) return;
        depth = Math.max(0, value);
        applyDepth();
      },
      cue(name) {
        if (!enabled || !cues[name] || context.state !== 'running') return;
        for (const note of cues[name]) {
          const start = context.currentTime + note.delay;
          const tone = context.createOscillator();
          const envelope = context.createGain();
          tone.type = 'sine';
          tone.frequency.setValueAtTime(note.hz * 1.018, start);
          tone.frequency.exponentialRampToValueAtTime(note.hz, start + 0.064);
          envelope.gain.setValueAtTime(0.0001, start);
          envelope.gain.exponentialRampToValueAtTime(note.level, start + 0.026);
          envelope.gain.exponentialRampToValueAtTime(0.0001, start + note.decay);
          tone.connect(envelope).connect(master);
          tone.start(start);
          tone.stop(start + note.decay);
        }
      },
      dispose() {
        finished = true;
        enabled = false;
        if (context) void context.close();
      },
    };
  };
})(window);
