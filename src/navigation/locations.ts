import * as vscode from 'vscode';
import type { Side, SideMap } from '../review/sideMap';
import { isCompiled } from './counterparts';

export type ProviderResult = (vscode.Location | vscode.LocationLink)[] | undefined;

/** Merges both result shapes. */
export function toLocations(results: ProviderResult): vscode.Location[] {
  return (results ?? []).map((result) => 'targetUri' in result
    ? new vscode.Location(result.targetUri, result.targetSelectionRange ?? result.targetRange)
    : result);
}

/** Removes repetitions and drops results from the other version of the code, or compiled from either. */
export function locationsOnSide(results: ProviderResult, side: Side | undefined, map: SideMap): vscode.Location[] {
  const unique = new Map<string, vscode.Location>();
  for (const location of toLocations(results)) {
    if (isCompiled(location.uri)) continue;
    const found = location.uri.scheme === 'file' ? map.locate(location.uri.fsPath) : undefined;
    if (found && side && found.side !== side) continue;
    unique.set(`${location.uri.toString()}#${location.range.start.line}:${location.range.start.character}`, location);
  }
  return [...unique.values()];
}
