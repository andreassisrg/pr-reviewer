import * as vscode from 'vscode';
import { GitHubError, type GitHubErrorKind } from './github/client';
import { redact } from './redact';

export interface MessageNode {
  kind: 'message';
  label: string;
  detail?: string;
  icon?: string;
  command?: string;
}

const errorLabels: Record<GitHubErrorKind, string> = {
  unauthorized: 'GitHub session expired',
  sso: 'Single sign-on required',
  rateLimit: 'GitHub request limit reached',
  forbidden: 'Permission denied',
  notFound: 'Repository not found on GitHub',
  rejected: 'Request rejected by GitHub',
  server: 'Unexpected GitHub response',
  offline: 'GitHub is unreachable',
};

export function messageItem({ label, detail, icon, command }: MessageNode): vscode.TreeItem {
  const item = new vscode.TreeItem(label);
  item.description = detail;
  item.tooltip = detail ?? label;
  if (icon) item.iconPath = new vscode.ThemeIcon(icon);
  if (command) item.command = { command, title: label };
  return item;
}

/** Explains a problem and offers what the user can do about it. */
export function errorMessages(error: unknown, fallback: string, retryCommand: string): MessageNode[] {
  const kind = error instanceof GitHubError ? error.kind : undefined;
  const nodes: MessageNode[] = [
    { kind: 'message', label: kind ? errorLabels[kind] : fallback, detail: describeError(error), icon: 'warning' },
  ];
  if (kind === 'unauthorized' || kind === 'sso') {
    nodes.push({ kind: 'message', label: 'Sign In Again', icon: 'sign-in', command: 'prReviewer.signIn' });
  }
  nodes.push({ kind: 'message', label: 'Try Again', icon: 'refresh', command: retryCommand });
  return nodes;
}

export function describeError(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}

/** Drops control and text-direction characters, which could make a title read as something else. */
export function plainText(text: string): string {
  return text.replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' ');
}
