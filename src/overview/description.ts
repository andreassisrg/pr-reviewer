/** The address when it is a plain https one, which is all that a link from GitHub may open. */
export function httpsUrl(text: string | undefined): string | undefined {
  if (!text || !URL.canParse(text)) return undefined;
  const { protocol, username, password, href } = new URL(text);
  return protocol === 'https:' && !username && !password ? href : undefined;
}

const plainTags = new Set([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'del', 's', 'ins', 'sub', 'sup', 'blockquote',
  'code', 'pre', 'kbd', 'samp', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'details', 'summary',
  'div', 'span',
]);
const imageHosts = /^https:\/\/(?:[\w-]+\.)*githubusercontent\.com\//i;
const tagPattern = /<(\/?)([a-z][a-z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/gi;
const attributePattern = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

/**
 * Rebuilds the HTML that GitHub rendered from known tags only, without any of its attributes except
 * https links and images that GitHub itself serves. Everything else becomes text or is dropped.
 */
export function sanitizeHtml(html: string): string {
  let result = '';
  let end = 0;
  for (const match of html.matchAll(tagPattern)) {
    result += escapeText(html.slice(end, match.index)) + rebuildTag(match);
    end = match.index + match[0].length;
  }
  return result + escapeText(html.slice(end));
}

function rebuildTag([, slash, rawName = '', rawAttributes = '']: RegExpMatchArray): string {
  const name = rawName.toLowerCase();
  if (plainTags.has(name)) return `<${slash}${name}>`;
  if (name === 'a' && slash) return '</a>';
  const attributes = new Map([...rawAttributes.matchAll(attributePattern)].map(
    ([, key = '', double, single, bare]) => [key.toLowerCase(), escapeQuotes(double ?? single ?? bare ?? '')]));
  if (name === 'a') {
    const href = attributes.get('href') ?? '';
    return /^https:\/\//i.test(href) ? `<a href="${href}" title="${href}">` : '<a>';
  }
  if (name === 'img') {
    const src = attributes.get('src') ?? '';
    const alt = attributes.get('alt') ?? '';
    return imageHosts.test(src) ? `<img src="${src}" alt="${alt}">` : alt && `[${alt}]`;
  }
  if (name === 'input' && attributes.get('type') === 'checkbox') return /\schecked\b/i.test(rawAttributes) ? '&#9745; ' : '&#9744; ';
  return '';
}

/** The text already has its entities, so only what could still open a tag changes. */
function escapeText(text: string): string {
  return text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function escapeQuotes(text: string): string {
  return escapeText(text).replaceAll('"', '&quot;');
}

const style = `
  body { max-width: 860px; margin: 0 auto; padding: 8px 24px 32px; color: var(--vscode-editor-foreground);
    background: var(--vscode-editor-background); font: var(--vscode-font-size)/1.6 var(--vscode-font-family); overflow-wrap: anywhere; }
  h1, h2 { padding-bottom: 4px; border-bottom: 1px solid var(--vscode-widget-border, transparent); font-weight: 600; }
  a { color: var(--vscode-textLink-foreground); }
  a:not([href]) { color: inherit; }
  img { max-width: 100%; }
  code, pre, kbd { font-family: var(--vscode-editor-font-family); background: var(--vscode-textCodeBlock-background); border-radius: 3px; }
  code, kbd { padding: 1px 4px; }
  pre { padding: 12px; overflow: auto; overflow-wrap: normal; }
  pre code { padding: 0; }
  blockquote { margin-inline: 0; padding-inline-start: 12px; border-inline-start: 4px solid var(--vscode-textBlockQuote-border); }
  table { border-collapse: collapse; }
  th, td { padding: 4px 10px; border: 1px solid var(--vscode-widget-border, currentColor); }
  .empty { color: var(--vscode-descriptionForeground); }
`;

/** A page that can run nothing and reach nothing but GitHub's image servers. `title` is plain text. */
export function descriptionPage(title: string, html: string, nonce: string): string {
  const heading = escapeText(title.replaceAll('&', '&amp;'));
  const csp = `default-src 'none'; img-src https://*.githubusercontent.com; style-src 'nonce-${nonce}'; form-action 'none'; base-uri 'none'`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${heading}</title>
<style nonce="${nonce}">${style}</style>
</head>
<body>
<h1>${heading}</h1>
${html.trim() ? sanitizeHtml(html) : '<p class="empty">No description provided.</p>'}
</body>
</html>`;
}
