import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { RootFileServer } from './rootFileServer';
import { HostToWebviewMessage, RootFileDescriptor, WebviewToHostMessage } from './shared/protocol';

class RootDocument implements vscode.CustomDocument {
  constructor(public readonly uri: vscode.Uri) {}
  dispose(): void {
    // Read-only document; nothing to release
  }
}

export class RootEditorProvider implements vscode.CustomReadonlyEditorProvider<RootDocument> {
  public static readonly viewType = 'rootViewerPro.editor';

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly fileServer: RootFileServer
  ) {}

  async openCustomDocument(
    uri: vscode.Uri,
    _openContext: vscode.CustomDocumentOpenContext,
    _token: vscode.CancellationToken
  ): Promise<RootDocument> {
    return new RootDocument(uri);
  }

  async resolveCustomEditor(
    document: RootDocument,
    webviewPanel: vscode.WebviewPanel,
    _token: vscode.CancellationToken
  ): Promise<void> {
    const port = await this.fileServer.start();
    const initialFile = this.fileServer.registerFile(document.uri.fsPath);
    const panelFiles = new Map<string, RootFileDescriptor>([[initialFile.id, initialFile]]);

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')],
      portMapping: [{ webviewPort: port, extensionHostPort: port }],
    };

    webviewPanel.webview.html = this.getHtmlForWebview(webviewPanel.webview, port);

    const post = (msg: HostToWebviewMessage) => {
      void webviewPanel.webview.postMessage(msg);
    };

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg: WebviewToHostMessage) => {
      switch (msg.type) {
        case 'ready': {
          post({ type: 'init', files: Array.from(panelFiles.values()) });
          break;
        }
        case 'requestAddFile': {
          const defaultDir = vscode.Uri.file(path.dirname(document.uri.fsPath));
          const uris = await vscode.window.showOpenDialog({
            canSelectMany: true,
            canSelectFolders: false,
            defaultUri: defaultDir,
            filters: { 'ROOT Files': ['root'], 'All Files': ['*'] },
            openLabel: 'Add ROOT File for Comparison',
          });
          if (!uris || uris.length === 0) {
            return;
          }
          for (const uri of uris) {
            const desc = this.fileServer.registerFile(uri.fsPath);
            panelFiles.set(desc.id, desc);
            post({ type: 'fileAdded', file: desc });
          }
          break;
        }
        case 'removeFile': {
          panelFiles.delete(msg.fileId);
          post({ type: 'fileRemoved', fileId: msg.fileId });
          break;
        }
        case 'refreshFile': {
          const updated = this.fileServer.getDescriptor(msg.fileId);
          if (updated) {
            panelFiles.set(updated.id, updated);
            post({ type: 'fileUpdated', file: updated });
          } else {
            post({ type: 'error', message: 'File could not be refreshed.' });
          }
          break;
        }
        case 'saveImage': {
          const ext = path.extname(msg.suggestedName).replace('.', '') || 'png';
          const defaultUri = vscode.Uri.file(
            path.join(path.dirname(document.uri.fsPath), msg.suggestedName)
          );
          const saveUri = await vscode.window.showSaveDialog({
            defaultUri,
            filters:
              ext === 'svg'
                ? { 'SVG Image': ['svg'] }
                : { 'PNG Image': ['png'] },
          });
          if (!saveUri) {
            return;
          }
          try {
            const buf = msg.isBase64
              ? Buffer.from(msg.data, 'base64')
              : Buffer.from(msg.data, 'utf8');
            fs.writeFileSync(saveUri.fsPath, buf);
            void vscode.window.showInformationMessage(`Saved ${path.basename(saveUri.fsPath)}`);
          } catch (err) {
            void vscode.window.showErrorMessage(
              `Failed to save image: ${err instanceof Error ? err.message : String(err)}`
            );
          }
          break;
        }
      }
    });

    webviewPanel.onDidDispose(() => {
      msgSub.dispose();
    });
  }

  private getHtmlForWebview(webview: vscode.Webview, port: number): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.css')
    );
    const nonce = crypto.randomBytes(16).toString('hex');

    const csp = [
      `default-src 'none'`,
      `img-src ${webview.cspSource} data: blob:`,
      `font-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src ${webview.cspSource} 'nonce-${nonce}' 'unsafe-eval'`,
      `connect-src ${webview.cspSource} http://localhost:${port} http://127.0.0.1:${port} data: blob:`,
      `worker-src ${webview.cspSource} blob:`,
    ].join('; ');

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ROOT Viewer Pro</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="app">
    <aside id="sidebar">
      <div class="sidebar-header">
        <span class="sidebar-title">ROOT Files</span>
        <button id="btn-add-file" class="btn btn-primary btn-sm" title="Add another .root file for cross-file Draw('same')">+ Add File</button>
      </div>
      <div class="sidebar-search">
        <input id="tree-filter" type="text" placeholder="Filter objects by name..." autocomplete="off" />
      </div>
      <div id="tree-container" class="tree-container"></div>
      <div class="sidebar-footer">
        Tip: <strong>Click</strong> to draw &middot; <strong>Shift+Click</strong> or <strong>+Same</strong> to overlay
      </div>
    </aside>

    <div id="resizer" title="Drag to resize sidebar"></div>

    <main id="main-area">
      <header id="toolbar">
        <div class="toolbar-group">
          <label class="toggle-pill" title="When ON, clicking any histogram draws it on top of the current plot">
            <input type="checkbox" id="chk-same-mode" />
            <span>Draw Same Mode</span>
          </label>
          <label class="toggle-pill" title="Normalize all 1D histograms to the target area">
            <input type="checkbox" id="chk-normalize" />
            <span>Normalize Area</span>
          </label>
          <input id="input-norm-area" type="number" step="any" min="0.000001" value="1" class="input-compact" title="Target normalization area" disabled />
          <label class="toggle-pill compact" title="Divide by bin width (Integral('width')) when normalizing">
            <input type="checkbox" id="chk-norm-width" disabled />
            <span>/dx</span>
          </label>
        </div>

        <div class="toolbar-sep"></div>

        <div class="toolbar-group">
          <button id="btn-logx" class="btn btn-toggle btn-sm" title="Toggle Log X">LogX</button>
          <button id="btn-logy" class="btn btn-toggle btn-sm" title="Toggle Log Y">LogY</button>
          <button id="btn-logz" class="btn btn-toggle btn-sm" title="Toggle Log Z">LogZ</button>
          <button id="btn-grid" class="btn btn-toggle btn-sm" title="Toggle Grid">Grid</button>
          <button id="btn-legend" class="btn btn-toggle btn-sm active" title="Toggle Legend when overlaying histograms">Legend</button>
          <button id="btn-stats" class="btn btn-toggle btn-sm active" title="Toggle Statistics Box">Stats</button>
        </div>

        <div class="toolbar-sep"></div>

        <div class="toolbar-group">
          <button id="btn-clear" class="btn btn-sm" title="Clear canvas">Clear</button>
          <button id="btn-export-png" class="btn btn-sm" title="Export current plot as PNG">PNG</button>
          <button id="btn-export-svg" class="btn btn-sm" title="Export current plot as SVG">SVG</button>
        </div>
      </header>

      <section id="overlay-bar" class="overlay-bar hidden"></section>

      <section id="sparse-panel" class="sparse-panel hidden"></section>

      <div id="canvas-wrapper">
        <div id="plot-area"></div>
        <div id="empty-state" class="empty-state">
          <div class="empty-icon">&#128202;</div>
          <div class="empty-title">Select a histogram, canvas, or THnSparse from the tree</div>
          <div class="empty-sub">
            Use <strong>Shift+Click</strong> or <strong>+Same</strong> to superimpose across histograms and files,
            or toggle <strong>Normalize Area</strong> in the toolbar.
          </div>
        </div>
        <div id="status-toast" class="status-toast hidden"></div>
      </div>
    </main>
  </div>

  <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
