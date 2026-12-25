import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { ReviewEvent } from '../github/reviews';
import { eventLabels } from './rules';

export interface FormState {
  heading: string;
  notes: string[];
  events: ReviewEvent[];
  canDiscard: boolean;
  busy: boolean;
  error?: string;
}

export interface FormInput {
  event: ReviewEvent;
  summary: string;
}

type Message = { type: 'ready' } | { type: 'discard' } | ({ type: 'edit' | 'submit' } & FormInput);

export interface FormHandler {
  state(): FormState;
  /** What was typed so far. It outlives the form. */
  input: FormInput;
  submit(): unknown;
  discard(): unknown;
}

/** The editor tab where a review is written. VS Code has no native input for text with several lines. */
export class ReviewForm {
  private panel: vscode.WebviewPanel | undefined;

  constructor(private readonly handler: FormHandler) {}

  get visible(): boolean {
    return this.panel !== undefined;
  }

  show(): void {
    if (this.panel) return this.panel.reveal();
    const panel = vscode.window.createWebviewPanel('prReviewer.submitReview', 'Submit Review', vscode.ViewColumn.Active, {
      enableScripts: true, localResourceRoots: [],
    });
    this.panel = panel;
    panel.onDidDispose(() => { this.panel = undefined; });
    panel.webview.onDidReceiveMessage((message: Message) => this.receive(message));
    panel.webview.html = html();
  }

  /** The text goes along only when it did not come from the form, which may already be ahead of us. */
  update(withInput = false): void {
    void this.panel?.webview.postMessage({ ...this.handler.state(), input: withInput ? this.handler.input : undefined });
  }

  close(): void {
    this.panel?.dispose();
  }

  private receive(message: Message): void {
    if (message.type === 'ready') return this.update(true);
    if (message.type === 'discard') return void this.handler.discard();
    this.handler.input = { event: message.event, summary: message.summary };
    if (message.type === 'submit') void this.handler.submit();
  }
}

function html(): string {
  const nonce = randomBytes(16).toString('hex');
  const options = Object.entries(eventLabels).map(([event, label]) =>
    `<label><input type="radio" name="event" value="${event}"> ${label}</label>`).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<title>Submit Review</title>
<style nonce="${nonce}">
  body { max-width: 720px; padding: 8px 24px; }
  h1 { font-size: 1.4em; font-weight: 600; }
  fieldset { border: 0; margin: 16px 0; padding: 0; }
  legend, .summary { display: block; font-weight: 600; margin-bottom: 6px; padding: 0; }
  fieldset label { display: block; padding: 3px 0; }
  input { accent-color: var(--vscode-button-background); }
  textarea {
    background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
    box-sizing: border-box; color: var(--vscode-input-foreground); font: inherit; min-height: 160px; padding: 6px; resize: vertical; width: 100%;
  }
  :focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  button {
    background: var(--vscode-button-background); border: 1px solid var(--vscode-button-border, transparent);
    color: var(--vscode-button-foreground); cursor: pointer; font: inherit; margin: 12px 8px 0 0; padding: 5px 14px;
  }
  #discard { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  button:disabled { cursor: default; opacity: 0.5; }
  #error { color: var(--vscode-errorForeground); margin-top: 12px; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<h1 id="heading">Submit Review</h1>
<ul id="notes" aria-live="polite"></ul>
<form id="form">
  <fieldset><legend>Review</legend>
${options}
  </fieldset>
  <label class="summary" for="summary">Summary</label>
  <textarea id="summary" aria-describedby="error"></textarea>
  <div id="error" role="alert"></div>
  <button id="submit" type="submit" disabled>Submit Review</button>
  <button id="discard" type="button">Discard Pending Review...</button>
</form>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const find = (id) => document.getElementById(id);
  const radios = [...document.querySelectorAll('input[name=event]')];
  const send = (type) => vscode.postMessage({ type, event: radios.find((radio) => radio.checked).value, summary: find('summary').value });
  const choose = (event) => { for (const radio of radios) radio.checked = radio.value === event; };
  window.addEventListener('message', ({ data }) => {
    if (data.input) {
      find('summary').value = data.input.summary;
      choose(data.input.event);
    }
    find('heading').textContent = data.heading;
    // Announced again only when they change.
    if (find('notes').dataset.shown !== JSON.stringify(data.notes)) {
      find('notes').dataset.shown = JSON.stringify(data.notes);
      find('notes').replaceChildren(...data.notes.map((note) => Object.assign(document.createElement('li'), { textContent: note })));
    }
    for (const radio of radios) {
      radio.disabled = data.busy || !data.events.includes(radio.value);
      if (radio.checked && !data.events.includes(radio.value)) choose(data.events[0]);
    }
    find('summary').readOnly = data.busy;
    find('submit').disabled = find('discard').disabled = data.busy;
    find('submit').textContent = data.busy ? 'Submitting...' : 'Submit Review';
    find('discard').hidden = !data.canDiscard;
    find('error').textContent = data.error || '';
  });
  find('form').addEventListener('input', () => send('edit'));
  find('form').addEventListener('submit', (event) => { event.preventDefault(); send('submit'); });
  find('summary').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) find('form').requestSubmit(find('submit'));
  });
  find('discard').addEventListener('click', () => vscode.postMessage({ type: 'discard' }));
  choose('COMMENT');
  find('summary').focus();
  vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}
