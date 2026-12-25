import * as vscode from 'vscode';
import type { Side, SideMap } from '../review/sideMap';

export type ProviderResult = (vscode.Location | vscode.LocationLink)[] | undefined;

/** Merges both result shapes, removes repetitions and drops results from the other version of the code. */
export function locationsOnSide(results: ProviderResult, side: Side | undefined, map: SideMap): vscode.Location[] {
  const unique = new Map<string, vscode.Location>();
  for (const result of results ?? []) {
    const location = 'targetUri' in result
      ? new vscode.Location(result.targetUri, result.targetSelectionRange ?? result.targetRange)
      : result;
    const found = location.uri.scheme === 'file' ? map.locate(location.uri.fsPath) : undefined;
    if (found && side && found.side !== side) continue;
    unique.set(`${location.uri.toString()}#${location.range.start.line}:${location.range.start.character}`, location);
  }
  return [...unique.values()];
}
