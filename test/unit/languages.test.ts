import { expect, it } from 'vitest';
import { findLanguage } from '../../src/languages/languages';

it('finds the language of a document', () => {
  expect(findLanguage('cpp', '/a/main.cc')?.extensions[0]).toBe('ms-vscode.cpptools');
  // Without the extension, VS Code takes these for plain text.
  expect(findLanguage('plaintext', '/a/Main.kt')?.name).toBe('Kotlin');
  expect(findLanguage('plaintext', '/a/README')).toBeUndefined();
});
