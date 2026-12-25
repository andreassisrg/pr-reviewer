import { until } from './window';

interface Answer<T> { id: number; result?: { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } } }
interface Target { type: string; url: string; webSocketDebuggerUrl: string }

/**
 * Runs a script inside the visible webview, where VS Code offers extensions no way in. Returns nothing when the
 * webview goes away before it answers, as a form does right after it is submitted.
 */
export async function inWebview<T>(script: string): Promise<T | undefined> {
  const port = process.env['PR_REVIEWER_DEBUG_PORT'];
  const target = await until('the webview', async () => {
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[];
    return targets.find(({ type, url }) => type === 'iframe' && url.startsWith('vscode-webview://'));
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((done, failed) => { socket.onopen = done; socket.onerror = socket.onclose = failed; });
    const expression = `(() => { const document = window.document.querySelector('iframe#active-frame').contentDocument; ${script} })()`;
    const answer = new Promise<Answer<T> | undefined>((done) => {
      socket.onmessage = ({ data }) => {
        const message = JSON.parse(String(data)) as Answer<T>;
        if (message.id === 1) done(message);
      };
      socket.onclose = () => done(undefined);
      setTimeout(() => done(undefined), 3000);
    });
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    const result = (await answer)?.result;
    if (!result) return undefined;
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  } finally {
    socket.close();
  }
}
