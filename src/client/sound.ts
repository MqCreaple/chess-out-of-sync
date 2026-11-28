/**
 * Piece sounds, synthesised with the Web Audio API so no audio files are needed:
 *  - move: a short wooden "tock" (filtered noise click + low body),
 *  - capture: a heavier, lower double knock.
 */
import { SoundKind } from '../shared/protocol';

let ctx: AudioContext | null = null;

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
