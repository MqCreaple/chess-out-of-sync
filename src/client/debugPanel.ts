/**
 * Debug settings: edit GameConfig, fetch the move/capture log,
 * and dump the full board state (both are also written to the server's logs/ folder).
 */
import { PIECE_NAMES, PIECE_TYPES } from '../shared/board';
import { cloneConfig, DEFAULT_CONFIG, GameConfig, validateConfig } from '../shared/config';
import { ClientMessage } from '../shared/protocol';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export class ConfigForm {
  private config = cloneConfig(DEFAULT_CONFIG);

  constructor(
    private readonly form: HTMLFormElement,
    private readonly errors: HTMLElement,
    onApply: (config: GameConfig) => void,
  ) {
    this.reset(this.config);
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      const config = this.read();
      const errors = validateConfig(config);
      this.errors.textContent = errors.join('. ');
      if (errors.length) return;
      this.config = config;
      onApply(config);
    });
  }

  /** Show the server's current config unless the user is editing the form. */
  sync(config: GameConfig): void {
    if (this.form.contains(document.activeElement)) return;
    if (JSON.stringify(config) === JSON.stringify(this.config)) return;
    this.reset(config);
  }

  reset(config: GameConfig): void {
    this.config = cloneConfig(config);
    this.errors.textContent = '';
    this.build();
  }

  private build(): void {
    const c = this.config;
    const input = (key: string, value: number, label: string) =>
      `<input type="number" step="any" min="0" name="${key}" aria-label="${label}" value="${value}">`;
    let html = `<span>Global speed (×)</span><span class="wide">${input('speedMultiplier', c.speedMultiplier, 'Global speed multiplier')}</span>`;
    html += '<span class="head">Piece</span><span class="head">Move sq/s</span><span class="head">Observe sq/s</span>';
    for (const t of PIECE_TYPES) {
      const name = PIECE_NAMES[t];
      html += `<span>${name}</span>${input(`move.${t}`, c.moveSpeed[t], `${name} move speed`)}${input(`observe.${t}`, c.observeSpeed[t], `${name} observation speed`)}`;
    }
    html += `<span>Command sq/s</span><span class="wide">${input('commandSpeed', c.commandSpeed, 'Command speed')}</span>`;
    html += `<span>Signal sq/s</span><span class="wide">${input('signalSpeed', c.signalSpeed, 'Signal speed')}</span>`;
    html += `<span>Capture cooldown multiplier</span><span class="wide">${input('captureCooldownMultiplier', c.captureCooldownMultiplier, 'Capture cooldown multiplier')}</span>`;
    html += `<span>Fog seconds</span><span class="wide">${input('fogSeconds', c.fogSeconds, 'Fog seconds')}</span>`;
    html += `<span>Seconds per timer circle</span><span class="wide">${input('timerCircleSeconds', c.timerCircleSeconds, 'Seconds per timer circle')}</span>`;
    html += `<span>Marshal slowdown (×)</span><span class="wide">${input('marshalSlowdown', c.marshalSlowdown, 'Marshal slowdown factor')}</span>`;
    this.form.innerHTML = html;
  }

  private read(): GameConfig {
    const c = cloneConfig(this.config);
    const num = (name: string) => Number((this.form.elements.namedItem(name) as HTMLInputElement).value);
    c.speedMultiplier = num('speedMultiplier');
    for (const t of PIECE_TYPES) {
      c.moveSpeed[t] = num(`move.${t}`);
      c.observeSpeed[t] = num(`observe.${t}`);
    }
    c.commandSpeed = num('commandSpeed');
    c.signalSpeed = num('signalSpeed');
    c.captureCooldownMultiplier = num('captureCooldownMultiplier');
    c.fogSeconds = num('fogSeconds');
    c.timerCircleSeconds = num('timerCircleSeconds');
    c.marshalSlowdown = num('marshalSlowdown');
    return c;
  }

}

export class DebugPanel {
  private readonly configForm: ConfigForm;
  private readonly staleToggle = $<HTMLInputElement>('show-stale');

  constructor(send: (msg: ClientMessage) => void) {
    this.configForm = new ConfigForm($('debug-form'), $('debug-errors'), (config) => send({ t: 'debug:config', config }));
    $('debug-log').addEventListener('click', () => send({ t: 'debug:log' }));
    $('debug-dump').addEventListener('click', () => send({ t: 'debug:dump' }));
    $('text-close').addEventListener('click', () => $<HTMLDialogElement>('text-dialog').close());
  }

  get showStale(): boolean {
    return this.staleToggle.checked;
  }

  set showStale(value: boolean) {
    this.staleToggle.checked = value;
  }

  sync(config: GameConfig): void {
    this.configForm.sync(config);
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
