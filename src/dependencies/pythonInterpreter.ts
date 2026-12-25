import * as vscode from 'vscode';

interface PythonApi {
  environments: {
    getActiveEnvironmentPath(resource: vscode.Uri): { path: string };
    updateActiveEnvironmentPath(path: string, resource: vscode.Uri): Promise<void>;
  };
}

export const hasPython = () => vscode.extensions.getExtension('ms-python.python') !== undefined;

/**
 * Selects the interpreter of one folder. The Python extension remembers the choice in its own storage, so
 * no settings file appears in the review. A different choice the user makes later is respected.
 */
export async function useInterpreter(folder: vscode.Uri, interpreter: string, memory: vscode.Memento): Promise<void> {
  const remembered = `interpreter:${folder.toString()}`;
  const extension = vscode.extensions.getExtension<PythonApi>('ms-python.python');
  if (!extension || memory.get(remembered) === interpreter) return;
  const { environments } = await extension.activate();
  if (environments.getActiveEnvironmentPath(folder).path !== interpreter) {
    await environments.updateActiveEnvironmentPath(interpreter, folder);
  }
  await memory.update(remembered, interpreter);
}
