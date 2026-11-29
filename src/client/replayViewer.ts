/**
 * Game review: replays a finished game from the god view (the true board, both
 * sides' pieces and targets) with play / pause / seek, next to the game log.
 * The log line for the current moment is highlighted; clicking a line jumps there.
 */
import { Color, colorName } from '../shared/board';
import { DEFAULT_CONFIG } from '../shared/config';
import { GameReplay, OwnPiece, PlayerView, ReplayFrame } from '../shared/protocol';
import { BoardView } from './boardView';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** "1:05.3" */
export function formatTime(ms: number): string {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${minutes}:${seconds}`;
}

/** Index of the last item whose `at` is at or before `time` (-1 if none). */
export function lastAtOrBefore(items: ReadonlyArray<{ at: number }>, time: number): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (items[mid].at <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/** A PlayerView that shows every piece of both sides, with no fog. */
export function godView(frame: ReplayFrame | undefined, orientation: Color, now: number): PlayerView {
  const pieces: OwnPiece[] = (frame?.pieces ?? []).map(([id, color, type, square, target]) => ({
    id, color, type, square, target: target === -1 ? null : target, promotion: null, timers: [], unmoved: false,
  }));
  return {
    now, color: orientation, status: 'over', winner: null,
    cells: Array.from({ length: 64 }, () => ({ piece: null, refreshedAt: now })),
    direct: Array.from({ length: 64 }, (_, s) => s),
    pieces,
    captured: { byMe: [], ofMine: [] },
    config: DEFAULT_CONFIG,
  };
}

export class ReplayViewer {
  private readonly dialog = $<HTMLDialogElement>('replay-dialog');
  private readonly board = new BoardView($('replay-board'), () => {}, () => {});
  private readonly playButton = $<HTMLButtonElement>('replay-play');
  private readonly seek = $<HTMLInputElement>('replay-seek');
  private readonly clock = $<HTMLOutputElement>('replay-time');
  private readonly speed = $<HTMLSelectElement>('replay-speed');
  private readonly log = $<HTMLOListElement>('replay-log');
  private replay: GameReplay | null = null;
  private orientation: Color = 'w';
  private time = 0;
  private playing = false;
  private lastTick = 0;
  private currentLine = -2;
  private lines: HTMLLIElement[] = [];

  constructor() {
    $('replay-close').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('close', () => this.pause());
    this.playButton.addEventListener('click', () => (this.playing ? this.pause() : this.play()));
    this.seek.addEventListener('input', () => this.jump(Number(this.seek.value)));
    $('replay-prev').addEventListener('click', () => this.step(-1));
    $('replay-next').addEventListener('click', () => this.step(1));
    this.dialog.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLSelectElement) return;
      if (e.key === 'ArrowLeft') this.step(-1);
      else if (e.key === 'ArrowRight') this.step(1);
      else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) this.playButton.click();
      else return;
      e.preventDefault();
    });
  }

  open(replay: GameReplay, orientation: Color): void {
    this.replay = replay;
    this.orientation = orientation;
    this.board.setOrientation(orientation);
    this.seek.max = String(Math.ceil(replay.duration));
    $('replay-result').textContent = replay.winner ? `${colorName(replay.winner)} won` : 'Game stopped';
    this.lines = replay.log.map((entry) => {
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      const time = document.createElement('time');
      time.textContent = formatTime(entry.at);
      button.append(time, entry.text);
      button.addEventListener('click', () => this.jump(entry.at));
      li.append(button);
      return li;
    });
    this.log.replaceChildren(...this.lines);
    this.currentLine = -2;
    this.jump(0);
    if (!this.dialog.open) this.dialog.showModal();
  }

  private play(): void {
    if (!this.replay) return;
    if (this.time >= this.replay.duration) this.time = 0;
    this.playing = true;
    this.playButton.textContent = 'Pause';
    this.lastTick = performance.now();
    requestAnimationFrame(() => this.tick());
  }

  private pause(): void {
    this.playing = false;
    this.playButton.textContent = 'Play';
  }

  private tick(): void {
    if (!this.playing || !this.replay) return;
    const now = performance.now();
    this.time = Math.min(this.replay.duration, this.time + (now - this.lastTick) * Number(this.speed.value));
    this.lastTick = now;
    this.draw();
    if (this.time >= this.replay.duration) this.pause();
    else requestAnimationFrame(() => this.tick());
  }

  private jump(time: number): void {
    this.time = Math.max(0, Math.min(time, this.replay?.duration ?? 0));
    this.draw();
  }

  /** Jump to the previous or next moment the log has a line for. */
  private step(direction: 1 | -1): void {
    if (!this.replay) return;
    this.pause();
    const times = [...new Set(this.replay.log.map((e) => e.at))];
    const target = direction > 0
      ? times.find((t) => t > this.time + 0.5)
      : [...times].reverse().find((t) => t < this.time - 0.5);
    this.jump(target ?? (direction > 0 ? this.replay.duration : 0));
  }

  private draw(): void {
    const replay = this.replay;
    if (!replay) return;
    const frame = replay.frames[Math.max(0, lastAtOrBefore(replay.frames, this.time))];
    this.board.render({ view: godView(frame, this.orientation, this.time), now: this.time, playing: false, selected: null, hints: [], showStale: true });
    this.seek.value = String(Math.round(this.time));
    this.clock.textContent = `${formatTime(this.time)} / ${formatTime(replay.duration)}`;

    const current = lastAtOrBefore(replay.log, this.time);
    if (current === this.currentLine) return;
    this.lines.forEach((li, i) => {
      li.classList.toggle('future', i > current);
      li.classList.toggle('current', i === current);
    });
    this.currentLine = current;
    const line = this.lines[Math.max(0, current)];
    if (line) {
      const top = line.offsetTop; // the log list is the offset parent
      if (top < this.log.scrollTop || top > this.log.scrollTop + this.log.clientHeight - line.offsetHeight) {
        this.log.scrollTop = top - this.log.clientHeight / 2;
      }
    }
  }
}
