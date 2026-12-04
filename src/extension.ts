import * as vscode from 'vscode';
import { RootFileServer } from './rootFileServer';
import { RootEditorProvider } from './rootEditorProvider';

let fileServer: RootFileServer | undefined;

export function activate(context: vscode.ExtensionContext): void {
  fileServer = new RootFileServer();
  const provider = new RootEditorProvider(context, fileServer);

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(RootEditorProvider.viewType, provider, {
      webviewOptions: {
        retainContextWhenHidden: true,
      },
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('rootViewerPro.openWithViewer', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!target) {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          filters: { 'ROOT Files': ['root'] },
        });
        if (!picked || picked.length === 0) {
          return;
        }
        await vscode.commands.executeCommand('vscode.openWith', picked[0], RootEditorProvider.viewType);
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, RootEditorProvider.viewType);
    }),
    vscode.commands.registerCommand(
      'rootViewerPro.addToActiveViewer',
      async (uri?: vscode.Uri, allUris?: vscode.Uri[]) => {
        const targets = allUris && allUris.length > 0 ? allUris : uri ? [uri] : [];
        if (targets.length === 0) {
          return;
        }
        const added = provider.addFilesToActivePanel(targets.map((u) => u.fsPath));
        if (!added) {
          // No active ROOT Viewer Pro tab open yet — open the first file in a new viewer tab
          await vscode.commands.executeCommand('vscode.openWith', targets[0], RootEditorProvider.viewType);
        }
      }
    ),
    {
      dispose: () => {
        fileServer?.dispose();
        fileServer = undefined;
      },
    }
  );
}

export function deactivate(): void {
  fileServer?.dispose();
  fileServer = undefined;
}
