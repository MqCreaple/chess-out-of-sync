export class MarshalConsole {
  private readonly log = document.getElementById('marshal-reports') as HTMLOListElement;
  private readonly commands = document.getElementById('marshal-commands') as HTMLOListElement;
  private readonly commandLines = new Map<number, HTMLLIElement>();
  private readonly status = document.getElementById('marshal-status') as HTMLElement;
  private readonly input = document.getElementById('marshal-order') as HTMLInputElement;
  private readonly button = document.getElementById('marshal-send') as HTMLButtonElement;
  private readonly error = document.getElementById('marshal-error') as HTMLElement;

  constructor(sendOrder: (notation: string) => void) {
    document.getElementById('marshal-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      const notation = this.input.value.trim();
      if (this.input.disabled || !notation) return;
      this.showError('');
      sendOrder(notation);
      this.input.select();
    });
  }

  setStatus(text: string, active: boolean): void {
    if (this.status.textContent !== text) this.status.textContent = text;
    this.input.disabled = this.button.disabled = !active;
  }

  reset(): void {
    this.log.replaceChildren();
    this.commands.replaceChildren();
    this.commandLines.clear();
    this.input.value = '';
    this.showError('');
  }

  showError(message: string): void {
    this.error.textContent = message;
  }

  report(at: number, message: string): void {
    this.appendLine(this.log, this.setLine(document.createElement('li'), at, message));
  }

  updateCommand(id: number, at: number, message: string): void {
    const existing = this.commandLines.get(id);
    const line = this.setLine(existing ?? document.createElement('li'), at, message);
    if (!existing) {
      this.commandLines.set(id, line);
      this.appendLine(this.commands, line);
    }
  }

  private setLine(line: HTMLLIElement, at: number, message: string): HTMLLIElement {
    const seconds = Math.floor(at / 1000);
    const time = document.createElement('time');
    time.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    time.dateTime = `PT${at / 1000}S`;
    line.replaceChildren(time, message);
    return line;
  }

  private appendLine(feed: HTMLOListElement, line: HTMLLIElement): void {
    const follow = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 20;
    feed.append(line);
    if (follow) feed.scrollTop = feed.scrollHeight;
  }
}
