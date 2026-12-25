import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import * as vscode from 'vscode';
import { readEssentialSettings } from './folderSettings';
import type { ReviewSession } from './session';

/** Waits until VS Code noticed the settings that were just written to both sides. Gives up after a while. */
export async function settingsLoaded({ basePath, headPath }: ReviewSession): Promise<void> {
  const expected = await Promise.all([basePath, headPath].map(async (path) => ({ uri: vscode.Uri.file(path), settings: await readEssentialSettings(path) })));
  const isLoaded = () => expected.every(({ uri, settings }) => Object.entries(settings).every(([name, value]) => {
    // Not known while the extension that declares it is off.
    if (!isDeclared(name)) return true;
    return isDeepStrictEqual(vscode.workspace.getConfiguration(undefined, uri).inspect(name)?.workspaceFolderValue, value);
  }));
  for (let attempt = 0; attempt < 100 && !isLoaded(); attempt++) await delay(50);
}

function isDeclared(name: string): boolean {
  return !name.startsWith('java.') || vscode.extensions.getExtension('redhat.java') !== undefined;
}
