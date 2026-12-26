import * as vscode from 'vscode';

interface Box { text: string; tab: string | undefined }

/**
 * What was typed in new comments and not sent. VS Code keeps this to itself, but opens a document for each box. The
 * document closes when its tab is hidden, although VS Code shows the text again later.
 */
export class TypedText {
  private readonly boxes = new Map<vscode.TextDocument, Box>();
  private hidden: string[] = [];

  register(): vscode.Disposable {
    return vscode.Disposable.from(
      vscode.workspace.onDidOpenTextDocument((document) => this.read(document)),
      vscode.workspace.onDidChangeTextDocument(({ document }) => this.read(document)),
      vscode.workspace.onDidCloseTextDocument((document) => this.closed(document)),
    );
  }

  all(): string[] {
    return [...[...this.boxes.values()].map(({ text }) => text), ...this.hidden];
  }

  /** Called for text that reached GitHub. */
  forget(sent: string): void {
    for (const [document, { text }] of this.boxes) if (text === sent) this.boxes.delete(document);
    this.hidden = this.hidden.filter((text) => text !== sent);
  }

  private read(document: vscode.TextDocument): void {
    if (document.uri.scheme !== 'comment') return;
    const text = document.getText();
    if (text.trim() === '') {
      this.boxes.delete(document);
      return;
    }
    this.boxes.set(document, { text, tab: activeTabs()[0] });
    // Shown again.
    const index = this.hidden.indexOf(text);
    if (index >= 0) this.hidden.splice(index, 1);
  }

  private closed(document: vscode.TextDocument): void {
    const box = this.boxes.get(document);
    if (!box) return;
    this.boxes.delete(document);
    this.hidden.push(box.text);
    // Discarding a comment closes its box while the tab stays. The tabs may be announced after the document.
    setTimeout(() => {
      const index = this.hidden.indexOf(box.text);
      if (index >= 0 && activeTabs().includes(box.tab)) this.hidden.splice(index, 1);
    }, 500);
  }
}

/** The files compared in the visible tabs, starting with the focused one. */
function activeTabs(): (string | undefined)[] {
  const { all, activeTabGroup } = vscode.window.tabGroups;
  return [activeTabGroup, ...all].map(({ activeTab }) => {
    const input = activeTab?.input;
    return input instanceof vscode.TabInputTextDiff ? `${input.original.toString()} ${input.modified.toString()}` : undefined;
  });
}
