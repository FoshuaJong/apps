// Small synthesized sounds (no audio files). Quiet by design; muted state is
// remembered per browser. The AudioContext is created on the first user
// gesture because browsers block audio before one.

import { prefs } from '../prefs.js';

let ctx = null;
let master = null;

function audio() {
  if (prefs.muted) return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.22;
      master.connect(ctx.destination);
    } catch {
      return null;
    }
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

export function unlockAudio() {
  audio();
}

function tone(freq, { at = 0, dur = 0.25, type = 'sine', gain = 0.5, glideTo = null } = {}) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + at;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

function noise({ at = 0, dur = 0.18, from = 900, to = 2600, gain = 0.35, q = 1.2 } = {}) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + at;
  const length = Math.ceil(ac.sampleRate * dur);
  const buffer = ac.createBuffer(1, length, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.Q.value = q;
  filter.frequency.setValueAtTime(from, t0);
  filter.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  const g = ac.createGain();
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(g).connect(master);
  src.start(t0);
}

export const sfx = {
  draw() { noise({ dur: 0.22, from: 700, to: 2400, gain: 0.28 }); },
  flip() { noise({ dur: 0.06, from: 2500, to: 3200, gain: 0.3, q: 2 }); noise({ at: 0.09, dur: 0.07, from: 1800, to: 2600, gain: 0.22, q: 2 }); },
  file() { noise({ dur: 0.16, from: 2200, to: 800, gain: 0.18 }); },
  done() { tone(659.25, { dur: 0.35, gain: 0.22 }); tone(987.77, { at: 0.09, dur: 0.45, gain: 0.18 }); },
  pass() { tone(392, { dur: 0.3, gain: 0.16, glideTo: 349 }); },
  sticker() { tone(880, { dur: 0.09, type: 'triangle', gain: 0.25, glideTo: 1320 }); },
  tick() { tone(1200, { dur: 0.05, type: 'square', gain: 0.06 }); },
  reveal() { [523.25, 659.25, 783.99].forEach((f, i) => tone(f, { at: i * 0.07, dur: 0.4, gain: 0.16 })); },
  chime() { [1046.5, 1318.5, 1568].forEach((f, i) => tone(f, { at: i * 0.18, dur: 1.2, gain: 0.14 })); },
  join() { [784, 988, 1175].forEach((f, i) => tone(f, { at: i * 0.06, dur: 0.3, type: 'triangle', gain: 0.12 })); },
  name() { tone(1568, { dur: 0.25, type: 'sine', gain: 0.05, glideTo: 2093 }); },
};
