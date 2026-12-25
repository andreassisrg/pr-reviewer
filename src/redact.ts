/** Removes anything that looks like a credential before text is logged or shown. */
export function redact(text: string): string {
  return text
    .replace(/\b(?:gh[a-z]_|github_pat_)\w+/g, '***')
    .replace(/(authorization:\s*\w+\s+)\S+/gi, '$1***')
    .replace(/(\w+:\/\/)[^\s/@]+@/g, '$1***@');
}
