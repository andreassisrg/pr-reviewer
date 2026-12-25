/** Removes anything that looks like a credential before text is logged or shown. */
export function redact(text: string): string {
  return text
    .replace(/\b(?:gh[a-z]_|github_pat_)\w+/g, '***')
    .replace(/(authorization:\s*\w+\s+)\S+/gi, '$1***')
    .replace(/(\w+:\/\/)[^\s/@]+@/g, '$1***@');
}

/** VS Code turns `[text](command:...)` in notifications into links that run commands. */
export function withoutLinks(text: string): string {
  return text.replaceAll('](', ']\u200b(');
}

/** An image would tell its server who reads a comment, and when, so it becomes a link. */
export function withoutImages(markdown: string): string {
  // Without either of these there can be no image, and code that merely looks like one stays as it was written.
  if (!markdown.includes('](') && !markdown.includes(']:')) return markdown;
  return markdown.replaceAll('![', '!\u200b[');
}
