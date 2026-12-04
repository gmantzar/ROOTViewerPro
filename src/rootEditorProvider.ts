import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { RootFileServer } from './rootFileServer';
import {
  ExportFileKind,
  HostToWebviewMessage,
  RootFileDescriptor,
  WebviewToHostMessage,
} from './shared/protocol';

class RootDocument implements vscode.CustomDocument {
  constructor(public readonly uri: vscode.Uri) {}
  dispose(): void {
    // Read-only document; nothing to release
  }
}

interface PanelSession {
  panel: vscode.WebviewPanel;
  files: Map<string, RootFileDescriptor>;
  post: (msg: HostToWebviewMessage) => void;
}

const SAVE_FILTERS: Record<ExportFileKind, Record<string, string[]>> = {
  png: { 'PNG Image': ['png'] },
  svg: { 'SVG Image': ['svg'] },
  csv: { 'CSV Data': ['csv'] },
  py: { 'Python Matplotlib Script': ['py'] },
};

export class RootEditorProvider implements vscode.CustomReadonlyEditorProvider<RootDocument> {
  public static readonly viewType = 'rootViewerPro.editor';
  private readonly sessions = new Set<PanelSession>();
  private lastActiveSession: PanelSession | undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly fileServer: RootFileServer
  ) {}

  /**
   * Adds one or more .root file paths to the currently active (or most recently active) viewer tab.
   */
  public addFilesToActivePanel(fsPaths: string[]): boolean {
    const target =
      Array.from(this.sessions).find((s) => s.panel.active) ??
      this.lastActiveSession ??
      Array.from(this.sessions)[0];
    if (!target) {
      return false;
    }

    for (const fp of fsPaths) {
      if (!fs.existsSync(fp)) continue;
      const desc = this.fileServer.registerFile(fp);
      target.files.set(desc.id, desc);
      target.post({ type: 'fileAdded', file: desc });
    }
    target.panel.reveal(undefined, false);
    return true;
  }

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

    const session: PanelSession = { panel: webviewPanel, files: panelFiles, post };
    this.sessions.add(session);
    this.lastActiveSession = session;

    const viewStateSub = webviewPanel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        this.lastActiveSession = session;
      }
    });

    const addFilePaths = (pathsToAdd: string[]) => {
      let addedCount = 0;
      const missing: string[] = [];
      for (const raw of pathsToAdd) {
        const fsPath = this.resolveDroppedPath(raw);
        if (!fsPath) continue;
        if (!fs.existsSync(fsPath)) {
          missing.push(fsPath);
          continue;
        }
        const stat = fs.statSync(fsPath);
        if (stat.isDirectory()) continue;
        const desc = this.fileServer.registerFile(fsPath);
        panelFiles.set(desc.id, desc);
        post({ type: 'fileAdded', file: desc });
        addedCount++;
      }
      if (addedCount === 0 && missing.length > 0) {
        post({
          type: 'error',
          message: `Dropped file not found on extension host: ${missing[0]}`,
        });
      }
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
          addFilePaths(uris.map((u) => u.fsPath));
          break;
        }
        case 'addFileUris': {
          addFilePaths(msg.uris);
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
        case 'saveFile': {
          const defaultUri = vscode.Uri.file(
            path.join(path.dirname(document.uri.fsPath), msg.suggestedName)
          );
          const saveUri = await vscode.window.showSaveDialog({
            defaultUri,
            filters: SAVE_FILTERS[msg.kind] ?? { 'All Files': ['*'] },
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
              `Failed to save file: ${err instanceof Error ? err.message : String(err)}`
            );
          }
          break;
        }
        case 'copyText': {
          await vscode.env.clipboard.writeText(msg.text);
          break;
        }
      }
    });

    webviewPanel.onDidDispose(() => {
      msgSub.dispose();
      viewStateSub.dispose();
      this.sessions.delete(session);
      if (this.lastActiveSession === session) {
        this.lastActiveSession = Array.from(this.sessions)[0];
      }
    });
  }

  private resolveDroppedPath(raw: string): string | null {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      return null;
    }
    if (trimmed.includes('://')) {
      try {
        const parsed = vscode.Uri.parse(trimmed);
        return parsed.fsPath;
      } catch {
        return null;
      }
    }
    return trimmed;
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
        <button id="btn-add-file" class="btn btn-primary btn-sm" title="Browse to add another .root file for comparison">+ Add File</button>
      </div>
      <div class="sidebar-search">
        <input id="tree-filter" type="text" placeholder="Filter objects by name..." autocomplete="off" />
      </div>
      <div id="tree-container" class="tree-container"></div>
      <div class="sidebar-footer">
        Tip: <strong>Drop</strong> .root files here (hold <strong>Shift</strong> from Explorer) or right-click &rarr; <em>Add to Active Viewer</em>
      </div>
    </aside>

    <div id="resizer" title="Drag to resize sidebar"></div>

    <main id="main-area">
      <nav id="tab-bar" class="tab-bar" aria-label="Plot tabs"></nav>

      <header id="toolbar">
        <div class="toolbar-group">
          <label class="toggle-pill" title="When ON, clicking any histogram overlays it on the active tab">
            <input type="checkbox" id="chk-same-mode" />
            <span>Draw Same</span>
          </label>
          <label class="toggle-pill" title="Normalize histograms on this tab to target area">
            <input type="checkbox" id="chk-normalize" />
            <span>Norm Area</span>
          </label>
          <input id="input-norm-area" type="number" step="any" min="0.000001" value="1" class="input-compact" title="Target normalization area" disabled />
          <label class="toggle-pill compact" title="Divide by bin width (Integral('width')) when normalizing">
            <input type="checkbox" id="chk-norm-width" disabled />
            <span>/dx</span>
          </label>
        </div>

        <div class="toolbar-sep"></div>

        <div class="toolbar-group" id="rebin-group" title="Rebin active TH1 or TH2 histograms (non-destructive with Undo)">
          <span class="toolbar-label">Rebin</span>
          <input id="input-rebin-x" type="number" step="1" min="1" max="1000" value="2" class="input-bin" title="Rebin factor along X" />
          <span id="rebin-y-sep" class="toolbar-label hidden">&times;</span>
          <input id="input-rebin-y" type="number" step="1" min="1" max="1000" value="2" class="input-bin hidden" title="Rebin factor along Y (for TH2)" />
          <button id="btn-rebin-apply" class="btn btn-sm" title="Apply rebin factor">Apply</button>
          <button id="btn-rebin-undo" class="btn btn-sm" title="Undo last rebinning" disabled>Undo</button>
          <button id="btn-rebin-reset" class="btn btn-sm" title="Reset binning back to original (1x)" disabled>1&times;</button>
          <span id="rebin-status" class="rebin-badge hidden"></span>
        </div>

        <div class="toolbar-sep"></div>

        <div class="toolbar-group">
          <button id="btn-legend" class="btn btn-toggle btn-sm active" title="Toggle Legend">Legend</button>
          <button id="btn-stats" class="btn btn-toggle btn-sm active" title="Toggle Statistics Box">Stats</button>
        </div>

        <div class="toolbar-sep"></div>

        <div class="toolbar-group">
          <button id="btn-clear" class="btn btn-sm" title="Clear active tab canvas">Clear</button>
          <button id="btn-copy-png" class="btn btn-sm" title="Copy current plot to clipboard as PNG image">Copy PNG</button>
          <button id="btn-copy-svg" class="btn btn-sm" title="Copy current plot to clipboard as SVG markup">Copy SVG</button>
          <div class="dropdown-wrap" id="export-dropdown">
            <button id="btn-export-menu" class="btn btn-sm" title="Save plot or export histogram data">Export &#9662;</button>
            <div id="export-menu" class="dropdown-menu hidden">
              <button class="dropdown-item" data-export="png">Save as PNG (.png)</button>
              <button class="dropdown-item" data-export="svg">Save as SVG (.svg)</button>
              <div class="dropdown-sep"></div>
              <button class="dropdown-item" data-export="csv">Export Data as CSV (.csv)</button>
              <button class="dropdown-item" data-export="py">Export Matplotlib Script (.py)</button>
            </div>
          </div>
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
            Click to open in a new tab &middot; <strong>Shift+Click</strong> or <strong>+Same</strong> to overlay &middot;
            Drag &amp; drop extra <code>.root</code> files to compare across files.
          </div>
        </div>
        <div id="status-toast" class="status-toast hidden"></div>
      </div>
    </main>

    <div id="drop-overlay" class="drop-overlay hidden">
      <div class="drop-overlay-box">
        <div class="drop-overlay-title">Drop .root file(s) to add for comparison</div>
        <div class="drop-overlay-sub">Files will be added to the sidebar so you can Draw("same") across files</div>
      </div>
    </div>
  </div>

  <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
</body>
</html>`;
  }
}
