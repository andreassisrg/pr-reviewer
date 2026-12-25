import * as vscode from 'vscode';
import { httpsUrl } from './description';

const openLinkCommand = 'prReviewer.openLink';

/** Opens a link in the browser. VS Code still asks before going to a site the user has not trusted. */
export function openLinkCommandFor(url: string | undefined): vscode.Command | undefined {
  const safe = httpsUrl(url);
  return safe ? { command: openLinkCommand, title: 'Open in Browser', arguments: [safe] } : undefined;
}

export function registerLinks(): vscode.Disposable {
  return vscode.commands.registerCommand(openLinkCommand, async (url: unknown) => {
    const safe = typeof url === 'string' ? httpsUrl(url) : undefined;
    return safe !== undefined && vscode.env.openExternal(vscode.Uri.parse(safe, true));
  });
}
