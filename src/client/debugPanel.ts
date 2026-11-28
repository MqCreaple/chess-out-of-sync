/**
 * Debug settings: edit every speed in GameConfig, fetch the move/capture log,
 * and dump the full board state (both are also written to the server's logs/ folder).
 */
import { PIECE_NAMES, PIECE_TYPES } from '../shared/board';
import { cloneConfig, DEFAULT_CONFIG, GameConfig, validateConfig } from '../shared/config';
import { ClientMessage } from '../shared/protocol';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class DebugPanel {
  private config: GameConfig = cloneConfig(DEFAULT_CONFIG);
  private readonly form = $<HTMLFormElement>('debug-form');
  private readonly errors = $<HTMLParagraphElement>('debug-errors');

  private readonly staleToggle = $<HTMLInputElement>('show-stale');
  private readonly godToggle = $<HTMLInputElement>('god-view');
  /** Debug tools are only offered on the server computer. */
  private host = false;

  constructor(private readonly send: (msg: ClientMessage) => void) {
    this.build();
    $('debug-apply').addEventListener('click', () => this.apply());
    $('debug-log').addEventListener('click', () => this.send({ t: 'debug:log' }));
    $('debug-dump').addEventListener('click', () => this.send({ t: 'debug:dump' }));
    $('text-close').addEventListener('click', () => $<HTMLDialogElement>('text-dialog').close());
    this.godToggle.addEventListener('change', () => this.send({ t: 'debug:god', on: this.godToggle.checked }));
  }

  /** Show the panel only when the server says this browser runs on the server computer. */
  setHost(host: boolean): void {
    this.host = host;
    $('debug').classList.toggle('hidden', !host);
    if (!host) this.staleToggle.checked = this.godToggle.checked = false;
  }

  /** Ask the server again for god view (e.g. after joining or a rematch). */
  resendGodView(): void {
    if (this.host && this.godToggle.checked) this.send({ t: 'debug:god', on: true });
  }

  /** Debug view: out-of-view squares stay semi-grey instead of fully hidden. */
  get showStale(): boolean {
    return this.host && this.staleToggle.checked;
  }

  /** Show the server's current config unless the user is editing the form. */
  sync(config: GameConfig): void {
    if (this.form.contains(document.activeElement)) return;
    if (JSON.stringify(config) === JSON.stringify(this.config)) return;
    this.config = cloneConfig(config);
    this.build();
  }

  private build(): void {
    const c = this.config;
    const input = (key: string, value: number) =>
      `<input type="number" step="0.1" min="0.1" name="${key}" value="${value}">`;
    let html = '<span class="head">Piece</span><span class="head">Move sq/s</span><span class="head">Observe sq/s</span>';
    for (const t of PIECE_TYPES) {
      html += `<span>${PIECE_NAMES[t]}</span>${input(`move.${t}`, c.moveSpeed[t])}${input(`observe.${t}`, c.observeSpeed[t])}`;
    }
    html += `<span>Command sq/s</span><span class="wide">${input('commandSpeed', c.commandSpeed)}</span>`;
    html += `<span>Signal sq/s</span><span class="wide">${input('signalSpeed', c.signalSpeed)}</span>`;
    html += `<span>Fog seconds</span><span class="wide">${input('fogSeconds', c.fogSeconds)}</span>`;
    this.form.innerHTML = html;
  }

  private read(): GameConfig {
    const c = cloneConfig(this.config);
    const num = (name: string) => Number((this.form.elements.namedItem(name) as HTMLInputElement).value);
    for (const t of PIECE_TYPES) {
      c.moveSpeed[t] = num(`move.${t}`);
      c.observeSpeed[t] = num(`observe.${t}`);
    }
    c.commandSpeed = num('commandSpeed');
    c.signalSpeed = num('signalSpeed');
    c.fogSeconds = num('fogSeconds');
    return c;
  }

  private apply(): void {
    const config = this.read();
    const errors = validateConfig(config);
    this.errors.textContent = errors.join('; ');
    if (errors.length) return;
    this.config = config;
    this.send({ t: 'debug:config', config });
  }

  /** Show text from the server in a dialog with a download button. */
  static showText(title: string, filename: string, text: string): void {
    $('text-title').textContent = title;
    $('text-body').textContent = text;
    $('text-download').onclick = () => {
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    };
    $<HTMLDialogElement>('text-dialog').showModal();
  }
}
