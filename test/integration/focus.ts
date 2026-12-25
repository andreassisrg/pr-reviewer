import { createServer, type AddressInfo } from 'node:net';

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  await new Promise((done) => server.close(done));
  return port;
}

/**
 * Makes the window behave as focused, even with a locked screen or several windows open at once.
 * Lasts until the returned function is called.
 */
export function emulateFocus(port: number): () => void {
  let stopped = false;
  let socket: WebSocket | undefined;
  const connect = async () => {
    while (!stopped) {
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
        const page = targets.find(({ type, url }) => type === 'page' && url.includes('workbench'));
        if (page && !stopped) {
          socket = new WebSocket(page.webSocketDebuggerUrl);
          socket.onopen = () => socket?.send(JSON.stringify({ id: 1, method: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } }));
          return;
        }
      } catch {
        // The window is not up yet.
      }
      await new Promise((done) => setTimeout(done, 100));
    }
  };
  void connect();
  return () => {
    stopped = true;
    socket?.close();
  };
}
