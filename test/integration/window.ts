import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

export async function until<T>(description: string, probe: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + 25_000;
  for (;;) {
    const value = await probe();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}

export const folder = (name: string) => {
  const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
  assert.ok(found, `folder ${name}`);
  return found.uri;
};
