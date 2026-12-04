import { openFile, settings } from 'jsroot';
import { addUserStreamer, kUChar } from 'jsroot/io';
import {
  HostToWebviewMessage,
  RootFileDescriptor,
  WebviewToHostMessage,
} from '../shared/protocol';
import {
  UnpackedTHnSparse,
  isTHnSparseClassName,
  isTHnSparseObject,
  registerTHnSparseStreamer,
  unpackTHnSparse,
} from '../shared/thnSparse';
import { OverlayManager, rootColorToCss } from './overlayManager';
import { THnSparsePanel } from './thnSparsePanel';

declare function acquireVsCodeApi(): {
  postMessage(msg: WebviewToHostMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
};

// Register custom THnSparseArrayChunk streamer BEFORE opening any ROOT file
registerTHnSparseStreamer(addUserStreamer, kUChar);

// Tune JSROOT defaults for clean crisp rendering inside VS Code
settings.ContextMenu = true;
settings.ToolBar = 'popup';

const vscode = acquireVsCodeApi();

interface TreeNode {
  id: string;
  fileId: string;
  fileName: string;
  name: string;
  title: string;
  className: string;
  /** ROOT path inside TFile (for directory/key items) */
  rootPath: string;
  /** Direct in-memory object reference for items inside TList / TObjArray / TFolder */
  inMemoryObj?: any;
  isContainer: boolean;
  expanded: boolean;
  loaded: boolean;
  children: TreeNode[];
}

interface LoadedFileState {
  desc: RootFileDescriptor;
  tfile: any | null;
  rootNode: TreeNode;
}

const files = new Map<string, LoadedFileState>();
const sparseCache = new Map<string, UnpackedTHnSparse>();
let filterText = '';
let sameMode = false;

// DOM references
const treeContainer = document.getElementById('tree-container')!;
const treeFilterInput = document.getElementById('tree-filter') as HTMLInputElement;
const overlayBar = document.getElementById('overlay-bar')!;
const sparsePanelEl = document.getElementById('sparse-panel')!;
const plotArea = document.getElementById('plot-area')!;
const emptyState = document.getElementById('empty-state')!;
const statusToast = document.getElementById('status-toast')!;

const chkSameMode = document.getElementById('chk-same-mode') as HTMLInputElement;
const chkNormalize = document.getElementById('chk-normalize') as HTMLInputElement;
const inputNormArea = document.getElementById('input-norm-area') as HTMLInputElement;
const chkNormWidth = document.getElementById('chk-norm-width') as HTMLInputElement;

const btnAddFile = document.getElementById('btn-add-file')!;
const btnLogX = document.getElementById('btn-logx')!;
const btnLogY = document.getElementById('btn-logy')!;
const btnLogZ = document.getElementById('btn-logz')!;
const btnGrid = document.getElementById('btn-grid')!;
const btnLegend = document.getElementById('btn-legend')!;
const btnStats = document.getElementById('btn-stats')!;
const btnClear = document.getElementById('btn-clear')!;
const btnExportPng = document.getElementById('btn-export-png')!;
const btnExportSvg = document.getElementById('btn-export-svg')!;

let toastTimer: number | undefined;
function showToast(message: string, isError = false, sticky = false): void {
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
    toastTimer = undefined;
  }
  statusToast.textContent = message;
  statusToast.classList.remove('hidden', 'toast-error');
  if (isError) statusToast.classList.add('toast-error');
  if (!sticky) {
    toastTimer = window.setTimeout(() => {
      statusToast.classList.add('hidden');
    }, 3000);
  }
}

function hideToast(): void {
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
    toastTimer = undefined;
  }
  statusToast.classList.add('hidden');
}

const overlayManager = new OverlayManager(plotArea, () => {
  emptyState.classList.toggle('hidden', overlayManager.hasItems());
  renderOverlayBar();
});

const sparsePanel = new THnSparsePanel(sparsePanelEl, {
  onProject: async (hist, label, sourceInfo, asSame) => {
    const useSame = asSame || sameMode;
    if (useSame && overlayManager.hasItems()) {
      await overlayManager.drawSame(hist, label, sourceInfo, 'hist');
    } else {
      await overlayManager.drawSingle(hist, label, sourceInfo, hist._typename?.startsWith('TH2') ? 'colz' : 'hist');
    }
  },
});

function isContainerClass(className: string): boolean {
  return (
    className === 'TDirectory' ||
    className === 'TDirectoryFile' ||
    className === 'TList' ||
    className === 'THashList' ||
    className === 'TObjArray' ||
    className === 'TFolder'
  );
}

function canDrawSameClass(className: string): boolean {
  return (
    className.startsWith('TH1') ||
    className.startsWith('TProfile') ||
    className.startsWith('TGraph')
  );
}

function getClassBadge(className: string): { text: string; cls: string } {
  if (className === 'TFile') return { text: 'FILE', cls: 'badge-file' };
  if (className === 'TDirectory' || className === 'TDirectoryFile') return { text: 'DIR', cls: 'badge-dir' };
  if (className === 'TList' || className === 'THashList' || className === 'TObjArray' || className === 'TFolder') {
    return { text: 'LIST', cls: 'badge-dir' };
  }
  if (isTHnSparseClassName(className)) return { text: 'THnS', cls: 'badge-sparse' };
  if (className.startsWith('TH1') || (className.startsWith('TProfile') && !className.startsWith('TProfile2'))) {
    return { text: 'TH1', cls: 'badge-th1' };
  }
  if (className.startsWith('TH2') || className.startsWith('TProfile2')) return { text: 'TH2', cls: 'badge-th2' };
  if (className.startsWith('TH3')) return { text: 'TH3', cls: 'badge-th3' };
  if (className.startsWith('TGraph')) return { text: 'TGr', cls: 'badge-graph' };
  if (className === 'TCanvas' || className === 'TPad') return { text: 'CAN', cls: 'badge-canvas' };
  if (className === 'TTree' || className === 'TNtuple') return { text: 'TREE', cls: 'badge-tree' };
  return { text: className.slice(0, 5), cls: 'badge-other' };
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 ** 3)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 ** 2)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function keysToChildren(fileId: string, fileName: string, parentPath: string, keys: any[]): TreeNode[] {
  const visibleKeys = keys.filter(
    (k) => k.fName !== 'StreamerInfo' && k.fClassName !== 'TProcessID'
  );
  // Count occurrences of each key name to decide whether to show cycle numbers
  const nameCounts = new Map<string, number>();
  for (const k of visibleKeys) {
    nameCounts.set(k.fName, (nameCounts.get(k.fName) ?? 0) + 1);
  }

  return visibleKeys.map((k, idx) => {
    const hasDup = (nameCounts.get(k.fName) ?? 0) > 1;
    const keyWithCycle = `${k.fName};${k.fCycle}`;
    const displayName = hasDup ? keyWithCycle : k.fName;
    const fullPath = parentPath ? `${parentPath}/${keyWithCycle}` : keyWithCycle;
    const cls: string = k.fClassName || 'TObject';
    return {
      id: `${fileId}::${fullPath}::${idx}`,
      fileId,
      fileName,
      name: displayName,
      title: k.fTitle || '',
      className: cls,
      rootPath: fullPath,
      isContainer: isContainerClass(cls),
      expanded: false,
      loaded: false,
      children: [],
    };
  });
}

function collectionToChildren(
  fileId: string,
  fileName: string,
  parentPath: string,
  colObj: any
): TreeNode[] {
  const arr: any[] = colObj?.arr ?? colObj?.fFolders?.arr ?? [];
  return arr
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => {
      const cls: string = item._typename || 'TObject';
      const itemName: string = item.fName || `${cls}_${idx}`;
      const fullPath = `${parentPath}/${itemName}[${idx}]`;
      const isCont = isContainerClass(cls);
      return {
        id: `${fileId}::mem::${fullPath}::${idx}`,
        fileId,
        fileName,
        name: itemName,
        title: item.fTitle || '',
        className: cls,
        rootPath: fullPath,
        inMemoryObj: item,
        isContainer: isCont,
        expanded: false,
        loaded: !isCont,
        children: [],
      };
    });
}

async function addOrUpdateFile(desc: RootFileDescriptor, autoExpand = true): Promise<void> {
  // Clear cached sparse objects for this file
  for (const key of Array.from(sparseCache.keys())) {
    if (key.startsWith(`${desc.id}::`)) {
      sparseCache.delete(key);
    }
  }

  const rootNode: TreeNode = {
    id: `${desc.id}::ROOT`,
    fileId: desc.id,
    fileName: desc.name,
    name: desc.name,
    title: `${desc.fsPath} (${formatSize(desc.sizeBytes)})`,
    className: 'TFile',
    rootPath: '',
    isContainer: true,
    expanded: autoExpand,
    loaded: false,
    children: [],
  };

  const state: LoadedFileState = { desc, tfile: null, rootNode };
  files.set(desc.id, state);
  renderTree();

  try {
    showToast(`Opening ${desc.name}...`, false, true);
    const tfile = await openFile(desc.url);
    state.tfile = tfile;
    rootNode.children = keysToChildren(desc.id, desc.name, '', tfile.fKeys ?? []);
    rootNode.loaded = true;
    // Auto-expand single top-level directory (common in ALICE/O2Physics AnalysisResults.root)
    if (autoExpand && rootNode.children.length === 1 && rootNode.children[0].isContainer) {
      await toggleNodeExpand(rootNode.children[0], true);
    }
    hideToast();
    renderTree();
  } catch (err) {
    showToast(`Failed to open ${desc.name}: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

async function toggleNodeExpand(node: TreeNode, forceExpand?: boolean): Promise<void> {
  const nextExpanded = forceExpand ?? !node.expanded;
  node.expanded = nextExpanded;

  if (node.expanded && !node.loaded) {
    const fileState = files.get(node.fileId);
    if (!fileState?.tfile) return;

    try {
      showToast(`Loading ${node.name}...`, false, true);
      if (node.inMemoryObj) {
        node.children = collectionToChildren(node.fileId, node.fileName, node.rootPath, node.inMemoryObj);
        node.loaded = true;
      } else {
        const obj = await fileState.tfile.readObject(node.rootPath);
        if (obj?.fKeys) {
          node.children = keysToChildren(node.fileId, node.fileName, node.rootPath, obj.fKeys);
        } else if (obj?.arr || obj?.fFolders?.arr) {
          node.children = collectionToChildren(node.fileId, node.fileName, node.rootPath, obj);
        }
        node.loaded = true;
      }
      hideToast();
    } catch (err) {
      node.expanded = false;
      showToast(`Error reading ${node.name}: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  renderTree();
}

function buildDisplayLabel(node: TreeNode): string {
  const cleanName = node.name.replace(/;\d+$/, '');
  if (files.size > 1) {
    const shortFile = node.fileName.replace(/\.root$/i, '');
    return `[${shortFile}] ${cleanName}`;
  }
  return cleanName;
}

async function handleNodeDraw(node: TreeNode, forceSame: boolean): Promise<void> {
  const fileState = files.get(node.fileId);
  if (!fileState?.tfile) return;

  try {
    let obj = node.inMemoryObj;
    if (!obj) {
      showToast(`Reading ${node.name}...`, false, true);
      obj = await fileState.tfile.readObject(node.rootPath);
    }

    if (isTHnSparseObject(obj) || isTHnSparseClassName(node.className)) {
      const cacheKey = `${node.fileId}::${node.rootPath}`;
      let unpacked = sparseCache.get(cacheKey);
      if (!unpacked) {
        showToast(`Unpacking THnSparse (${(obj.fFilledBins ?? 0).toLocaleString()} bins)...`, false, true);
        // Yield a frame so the toast visibly renders before heavy synchronous unpack
        await new Promise((r) => setTimeout(r, 10));
        unpacked = unpackTHnSparse(obj);
        sparseCache.set(cacheKey, unpacked);
      }
      hideToast();
      const prefix = `${node.fileName} : ${node.rootPath}`;
      await sparsePanel.open(unpacked, prefix);
      return;
    }

    hideToast();
    const label = buildDisplayLabel(node);
    const sourceInfo = `${node.fileName} : ${node.rootPath}`;
    const useSame = forceSame || sameMode;
    if (useSame && overlayManager.hasItems()) {
      await overlayManager.drawSame(obj, label, sourceInfo);
    } else {
      await overlayManager.drawSingle(obj, label, sourceInfo);
    }
  } catch (err) {
    showToast(`Failed to draw ${node.name}: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function nodeMatchesFilter(node: TreeNode, q: string): boolean {
  if (!q) return true;
  if (
    node.name.toLowerCase().includes(q) ||
    node.title.toLowerCase().includes(q) ||
    node.className.toLowerCase().includes(q)
  ) {
    return true;
  }
  return node.children.some((c) => nodeMatchesFilter(c, q));
}

function renderTree(): void {
  treeContainer.innerHTML = '';
  const q = filterText.trim().toLowerCase();

  for (const fileState of files.values()) {
    const fileEl = renderNodeElement(fileState.rootNode, 0, q, true);
    if (fileEl) {
      treeContainer.appendChild(fileEl);
    }
  }
}

function renderNodeElement(
  node: TreeNode,
  depth: number,
  q: string,
  isFileRoot = false
): HTMLElement | null {
  if (q && !isFileRoot && !nodeMatchesFilter(node, q)) {
    return null;
  }

  const wrapper = document.createElement('div');
  wrapper.className = isFileRoot ? 'tree-file-group' : 'tree-node';

  const row = document.createElement('div');
  row.className = `tree-row ${isFileRoot ? 'tree-row-file' : ''}`;
  row.style.paddingLeft = `${depth * 14 + 6}px`;
  row.title = node.title ? `${node.name} (${node.className}) — ${node.title}` : `${node.name} (${node.className})`;

  const twisty = document.createElement('span');
  twisty.className = 'tree-twisty';
  twisty.textContent = node.isContainer ? (node.expanded ? '▾' : '▸') : '';
  row.appendChild(twisty);

  const badge = getClassBadge(node.className);
  const badgeEl = document.createElement('span');
  badgeEl.className = `badge ${badge.cls}`;
  badgeEl.textContent = badge.text;
  row.appendChild(badgeEl);

  const labelEl = document.createElement('span');
  labelEl.className = 'tree-label';
  labelEl.textContent = node.name;
  row.appendChild(labelEl);

  // Action buttons on right of row
  const actionsEl = document.createElement('span');
  actionsEl.className = 'tree-row-actions';

  if (isFileRoot) {
    const refreshBtn = document.createElement('button');
    refreshBtn.className = 'btn-icon tree-action-btn';
    refreshBtn.textContent = '↻';
    refreshBtn.title = 'Reload file from disk';
    refreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      vscode.postMessage({ type: 'refreshFile', fileId: node.fileId });
    });
    actionsEl.appendChild(refreshBtn);

    if (files.size > 1) {
      const removeBtn = document.createElement('button');
      removeBtn.className = 'btn-icon tree-action-btn';
      removeBtn.textContent = '×';
      removeBtn.title = 'Remove file from sidebar';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        vscode.postMessage({ type: 'removeFile', fileId: node.fileId });
      });
      actionsEl.appendChild(removeBtn);
    }
  } else if (!node.isContainer && canDrawSameClass(node.className)) {
    const sameBtn = document.createElement('button');
    sameBtn.className = 'btn-same-pill';
    sameBtn.textContent = '+ Same';
    sameBtn.title = 'Overlay onto current plot (Draw("same"))';
    sameBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void handleNodeDraw(node, true);
    });
    actionsEl.appendChild(sameBtn);
  }

  row.appendChild(actionsEl);

  row.addEventListener('click', (e) => {
    if (node.isContainer) {
      void toggleNodeExpand(node);
    } else {
      void handleNodeDraw(node, e.shiftKey);
    }
  });

  wrapper.appendChild(row);

  if (node.isContainer && (node.expanded || (q && node.children.length > 0))) {
    const childrenWrap = document.createElement('div');
    childrenWrap.className = 'tree-children';
    for (const child of node.children) {
      const childEl = renderNodeElement(child, depth + 1, q, false);
      if (childEl) childrenWrap.appendChild(childEl);
    }
    wrapper.appendChild(childrenWrap);
  }

  return wrapper;
}

function renderOverlayBar(): void {
  const items = overlayManager.getItems();
  if (items.length === 0) {
    overlayBar.classList.add('hidden');
    overlayBar.innerHTML = '';
    return;
  }

  overlayBar.classList.remove('hidden');
  overlayBar.innerHTML = '';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'overlay-bar-title';
  titleSpan.textContent = items.length > 1 ? `Overlay (${items.length}):` : 'Active:';
  overlayBar.appendChild(titleSpan);

  for (const item of items) {
    const chip = document.createElement('div');
    chip.className = `overlay-chip ${item.visible ? '' : 'chip-hidden'}`;
    chip.title =
      item.rawIntegral !== undefined
        ? `${item.sourceInfo}\nIntegral = ${item.rawIntegral.toPrecision(6)}`
        : item.sourceInfo;

    const colorDot = document.createElement('button');
    colorDot.className = 'color-swatch';
    colorDot.style.backgroundColor = rootColorToCss(item.color);
    colorDot.title = 'Click to cycle color';
    colorDot.addEventListener('click', () => {
      void overlayManager.cycleItemColor(item.id);
    });
    chip.appendChild(colorDot);

    const eyeBtn = document.createElement('button');
    eyeBtn.className = 'btn-icon chip-btn';
    eyeBtn.textContent = item.visible ? '●' : '○';
    eyeBtn.title = item.visible ? 'Hide curve' : 'Show curve';
    eyeBtn.addEventListener('click', () => {
      void overlayManager.toggleVisibility(item.id);
    });
    chip.appendChild(eyeBtn);

    const lbl = document.createElement('span');
    lbl.className = 'chip-label';
    lbl.textContent = item.label;
    chip.appendChild(lbl);

    const optInput = document.createElement('input');
    optInput.type = 'text';
    optInput.className = 'chip-opt-input';
    optInput.value = item.drawOpt;
    optInput.placeholder = 'opt';
    optInput.title = 'ROOT Draw option (e.g. hist, E1, P, L, colz) — press Enter';
    optInput.addEventListener('change', () => {
      void overlayManager.updateItemDrawOpt(item.id, optInput.value);
    });
    chip.appendChild(optInput);

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-icon chip-btn chip-del';
    delBtn.textContent = '×';
    delBtn.title = 'Remove from canvas';
    delBtn.addEventListener('click', () => {
      void overlayManager.removeItem(item.id);
    });
    chip.appendChild(delBtn);

    overlayBar.appendChild(chip);
  }
}

// Toolbar event wiring
btnAddFile.addEventListener('click', () => {
  vscode.postMessage({ type: 'requestAddFile' });
});

treeFilterInput.addEventListener('input', () => {
  filterText = treeFilterInput.value;
  renderTree();
});

chkSameMode.addEventListener('change', () => {
  sameMode = chkSameMode.checked;
});

chkNormalize.addEventListener('change', () => {
  const enabled = chkNormalize.checked;
  inputNormArea.disabled = !enabled;
  chkNormWidth.disabled = !enabled;
  void overlayManager.updateOptions({
    normalizeArea: enabled,
    targetArea: parseFloat(inputNormArea.value) || 1,
    normalizeUseWidth: chkNormWidth.checked,
  });
});

inputNormArea.addEventListener('change', () => {
  const val = parseFloat(inputNormArea.value);
  if (Number.isFinite(val) && val > 0) {
    void overlayManager.updateOptions({ targetArea: val });
  }
});

chkNormWidth.addEventListener('change', () => {
  void overlayManager.updateOptions({ normalizeUseWidth: chkNormWidth.checked });
});

function wireToggle(btn: HTMLElement, key: 'logX' | 'logY' | 'logZ' | 'grid' | 'showLegend' | 'showStats'): void {
  btn.addEventListener('click', () => {
    const next = !overlayManager.options[key];
    btn.classList.toggle('active', next);
    void overlayManager.updateOptions({ [key]: next });
  });
}

wireToggle(btnLogX, 'logX');
wireToggle(btnLogY, 'logY');
wireToggle(btnLogZ, 'logZ');
wireToggle(btnGrid, 'grid');
wireToggle(btnLegend, 'showLegend');
wireToggle(btnStats, 'showStats');

btnClear.addEventListener('click', () => {
  void overlayManager.clear();
});

btnExportSvg.addEventListener('click', () => {
  const svg = overlayManager.exportSvg();
  if (!svg) {
    showToast('Nothing plotted to export.', true);
    return;
  }
  vscode.postMessage({
    type: 'saveImage',
    suggestedName: 'root_plot.svg',
    data: svg,
    isBase64: false,
  });
});

btnExportPng.addEventListener('click', async () => {
  try {
    const pngBase64 = await overlayManager.exportPngBase64();
    if (!pngBase64) {
      showToast('Nothing plotted to export.', true);
      return;
    }
    vscode.postMessage({
      type: 'saveImage',
      suggestedName: 'root_plot.png',
      data: pngBase64,
      isBase64: true,
    });
  } catch (err) {
    showToast(`PNG export failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
});

// Resizable sidebar
const sidebar = document.getElementById('sidebar')!;
const resizer = document.getElementById('resizer')!;
let dragging = false;
resizer.addEventListener('mousedown', () => {
  dragging = true;
  document.body.style.cursor = 'col-resize';
});
window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  const newWidth = Math.max(200, Math.min(600, e.clientX));
  sidebar.style.width = `${newWidth}px`;
});
window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  document.body.style.cursor = '';
  overlayManager.handleResize();
});

// Responsive JSROOT resize on container size changes
const resizeObserver = new ResizeObserver(() => {
  overlayManager.handleResize();
});
resizeObserver.observe(plotArea);

// Messages from VS Code Extension Host
window.addEventListener('message', (event: MessageEvent<HostToWebviewMessage>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init': {
      void (async () => {
        for (const f of msg.files) {
          await addOrUpdateFile(f, true);
        }
      })();
      break;
    }
    case 'fileAdded': {
      void addOrUpdateFile(msg.file, true);
      break;
    }
    case 'fileRemoved': {
      files.delete(msg.fileId);
      renderTree();
      break;
    }
    case 'fileUpdated': {
      void addOrUpdateFile(msg.file, true);
      break;
    }
    case 'error': {
      showToast(msg.message, true);
      break;
    }
  }
});

// Notify extension host that Webview is ready
vscode.postMessage({ type: 'ready' });
