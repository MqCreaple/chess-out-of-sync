/**
 * Wooden knocks for board play and telegraph tones for Marshal Mode,
 * synthesised with the Web Audio API.
 */
import { SoundKind } from '../shared/protocol';

let ctx: AudioContext | null = null;
let receivingUntil = 0;

/** Must be called from a user gesture (browsers block audio until then). */
export function unlockAudio(): void {
  ctx ??= new AudioContext();
  void ctx.resume();
}

function knock(at: number, pitch: number, volume: number, length: number): void {
  if (!ctx) return;
  // Noise burst for the click of wood on wood.
  const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * length), ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 4;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const band = ctx.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = pitch * 6;
  band.Q.value = 1.5;
  // Short sine for the body of the piece.
  const body = ctx.createOscillator();
  body.frequency.setValueAtTime(pitch, at);
  body.frequency.exponentialRampToValueAtTime(pitch * 0.6, at + length);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(volume, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + length);
  src.connect(band).connect(gain);
  body.connect(gain);
  gain.connect(ctx.destination);
  src.start(at);
  body.start(at);
  body.stop(at + length);
}

export function playSound(kind: SoundKind): void {
  if (!ctx) return;
  const t = ctx.currentTime;
  if (kind === 'move') {
    knock(t, 220, 0.35, 0.08);
  } else {
    knock(t, 150, 0.7, 0.14);
    knock(t + 0.07, 110, 0.5, 0.18);
  }
}

function telegraphPulse(audio: AudioContext, at: number, pitch: number, length: number): void {
  const tone = audio.createOscillator();
  tone.type = 'triangle';
  tone.frequency.setValueAtTime(pitch, at);
  const gain = audio.createGain();
  gain.gain.setValueAtTime(0.001, at);
  gain.gain.exponentialRampToValueAtTime(0.12, at + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.001, at + length);
  tone.connect(gain).connect(audio.destination);
  tone.start(at);
  tone.stop(at + length);
}

export function playTelegraph(kind: 'send' | 'receive'): void {
  if (!ctx) return;
  const at = ctx.currentTime;
  if (kind === 'send') {
    telegraphPulse(ctx, at, 700, 0.04);
    telegraphPulse(ctx, at + 0.065, 880, 0.06);
  } else if (at >= receivingUntil) {
    // Reports arriving together share a cue so the tones don't pile up.
    receivingUntil = at + 0.18;
    telegraphPulse(ctx, at, 530, 0.09);
    telegraphPulse(ctx, at + 0.13, 420, 0.05);
  }
}
