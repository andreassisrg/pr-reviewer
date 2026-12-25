import { until } from './window';

interface Target { type: string; url: string; webSocketDebuggerUrl: string }

/** Runs a script inside the visible webview, where VS Code offers extensions no way in. */
export async function inWebview<T>(script: string): Promise<T> {
  const port = process.env['PR_REVIEWER_DEBUG_PORT'];
  const target = await until('the webview', async () => {
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Target[];
    return targets.find(({ type, url }) => type === 'iframe' && url.startsWith('vscode-webview://'));
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
    const expression = `(() => { const document = window.document.querySelector('iframe#active-frame').contentDocument; ${script} })()`;
    const answer = new Promise<string>((done) => { socket.onmessage = ({ data }) => done(String(data)); });
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    const { result } = JSON.parse(await answer) as { result: { result: { value: T }; exceptionDetails?: { exception?: { description?: string } } } };
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  } finally {
    socket.close();
  }
}
