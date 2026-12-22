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
import { ColorPickerPopover, rootColorToCss, rootColorToName } from './colorPicker';
import { OverlayManager } from './overlayManager';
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
  /** Clean path without ;cycle suffixes for human-readable tooltips */
  displayPath: string;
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
const colorPicker = new ColorPickerPopover();
let filterText = '';
let sameMode = false;

// DOM references
const treeContainer = document.getElementById('tree-container')!;
const treeFilterInput = document.getElementById('tree-filter') as HTMLInputElement;
const tabBar = document.getElementById('tab-bar')!;
const overlayBar = document.getElementById('overlay-bar')!;
const sparsePanelEl = document.getElementById('sparse-panel')!;
const plotArea = document.getElementById('plot-area')!;
const emptyState = document.getElementById('empty-state')!;
const statusToast = document.getElementById('status-toast')!;

const chkSameMode = document.getElementById('chk-same-mode') as HTMLInputElement;
const chkNormalize = document.getElementById('chk-normalize') as HTMLInputElement;
const inputNormArea = document.getElementById('input-norm-area') as HTMLInputElement;
const chkNormWidth = document.getElementById('chk-norm-width') as HTMLInputElement;

const inputRebinX = document.getElementById('input-rebin-x') as HTMLInputElement;
const inputRebinY = document.getElementById('input-rebin-y') as HTMLInputElement;
const rebinYSep = document.getElementById('rebin-y-sep')!;
const btnRebinApply = document.getElementById('btn-rebin-apply') as HTMLButtonElement;
const btnRebinUndo = document.getElementById('btn-rebin-undo') as HTMLButtonElement;
const btnRebinReset = document.getElementById('btn-rebin-reset') as HTMLButtonElement;
const rebinStatus = document.getElementById('rebin-status')!;

const btnAddFile = document.getElementById('btn-add-file')!;
const btnLegend = document.getElementById('btn-legend')!;
const btnStats = document.getElementById('btn-stats')!;
const btnClear = document.getElementById('btn-clear')!;
const btnCopyPng = document.getElementById('btn-copy-png')!;
const btnCopySvg = document.getElementById('btn-copy-svg')!;
const btnExportMenu = document.getElementById('btn-export-menu')!;
const exportMenu = document.getElementById('export-menu')!;
const exportDropdown = document.getElementById('export-dropdown')!;
const dropOverlay = document.getElementById('drop-overlay')!;

// Instant floating tooltip for full filename + ROOT path on hover
const hoverTooltip = document.createElement('div');
hoverTooltip.className = 'path-tooltip hidden';
document.body.appendChild(hoverTooltip);

function attachPathTooltip(
  el: HTMLElement,
  fileName: string,
  rootPath: string,
  extraLine?: string
): void {
  const show = (e: MouseEvent) => {
    hoverTooltip.innerHTML = '';
    const fileRow = document.createElement('div');
    fileRow.className = 'tt-file';
    fileRow.textContent = fileName;
    hoverTooltip.appendChild(fileRow);

    if (rootPath) {
      const pathRow = document.createElement('div');
      pathRow.className = 'tt-path';
      pathRow.textContent = rootPath;
      hoverTooltip.appendChild(pathRow);
    }

    if (extraLine) {
      const extraRow = document.createElement('div');
      extraRow.className = 'tt-extra';
      extraRow.textContent = extraLine;
      hoverTooltip.appendChild(extraRow);
    }

    hoverTooltip.classList.remove('hidden');
    positionTooltip(e);
  };

  const move = (e: MouseEvent) => {
    if (!hoverTooltip.classList.contains('hidden')) {
      positionTooltip(e);
    }
  };

  const hide = () => {
    hoverTooltip.classList.add('hidden');
  };

  el.addEventListener('mouseenter', show);
  el.addEventListener('mousemove', move);
  el.addEventListener('mouseleave', hide);
}

function positionTooltip(e: MouseEvent): void {
  const pad = 12;
  const rect = hoverTooltip.getBoundingClientRect();
  let x = e.clientX + pad;
  let y = e.clientY + pad;
  if (x + rect.width > window.innerWidth - 8) {
    x = Math.max(8, e.clientX - rect.width - pad);
  }
  if (y + rect.height > window.innerHeight - 8) {
    y = Math.max(8, e.clientY - rect.height - pad);
  }
  hoverTooltip.style.left = `${x}px`;
  hoverTooltip.style.top = `${y}px`;
}

let toastTimer: number | undefined;
function showToast(
  message: string,
  level: boolean | 'info' | 'warning' | 'error' = false,
  sticky = false
): void {
  if (toastTimer !== undefined) {
    window.clearTimeout(toastTimer);
    toastTimer = undefined;
  }
  const kind = level === true ? 'error' : level === false ? 'info' : level;
  statusToast.textContent = message;
  statusToast.classList.remove('hidden', 'toast-error', 'toast-warning');
  if (kind === 'error') statusToast.classList.add('toast-error');
  if (kind === 'warning') statusToast.classList.add('toast-warning');
  if (!sticky) {
    const duration = kind === 'warning' || kind === 'error' ? 5000 : 3000;
    toastTimer = window.setTimeout(() => {
      statusToast.classList.add('hidden');
    }, duration);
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
  colorPicker.close();
  hoverTooltip.classList.add('hidden');
  emptyState.classList.toggle('hidden', overlayManager.hasItems());
  renderTabBar();
  syncToolbarWithActiveTab();
  renderOverlayBar();
});

const sparsePanel = new THnSparsePanel(sparsePanelEl, {
  onProject: async (hist, meta, asSame, isInitialOpen) => {
    const useSame = asSame || (isInitialOpen && sameMode);
    const drawOpt = hist._typename?.startsWith('TH2') ? 'colz' : 'hist';
    if (useSame && overlayManager.hasItems()) {
      await overlayManager.drawSame(hist, {
        label: meta.label,
        fileName: meta.fileName,
        rootPath: meta.rootPath,
        drawOpt,
        sparseKey: meta.sparseKey,
      });
    } else {
      // Open a new tab when first clicking a THnSparse (if active tab already has a different plot),
      // while subsequent live cut/axis edits update the THnSparse tab in place!
      const activeTab = overlayManager.getActiveTab();
      const openInNewTab =
        isInitialOpen ||
        (activeTab.items.length > 0 && activeTab.sparseKey !== meta.sparseKey);
      await overlayManager.drawSingle(
        hist,
        {
          label: meta.label,
          fileName: meta.fileName,
          rootPath: meta.rootPath,
          drawOpt,
          sparseKey: meta.sparseKey,
        },
        openInNewTab
      );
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
  if (
    className.startsWith('TGraph2D') ||
    className === 'TGraphPolar' ||
    className === 'TGraphPolargram' ||
    className === 'TGraphTime'
  ) {
    return false;
  }
  return (
    className.startsWith('TH1') ||
    (className.startsWith('TProfile') && !className.startsWith('TProfile2') && !className.startsWith('TProfile3')) ||
    className.startsWith('TGraph') ||
    className === 'TCutG'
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
  if (className === 'TMultiGraph') return { text: 'MGr', cls: 'badge-graph' };
  if (className.startsWith('TGraph2D')) return { text: 'Gr2D', cls: 'badge-th2' };
  if (className.startsWith('TGraph') || className === 'TCutG') return { text: 'TGr', cls: 'badge-graph' };
  if (className === 'TCanvas' || className === 'TPad') return { text: 'CAN', cls: 'badge-canvas' };
  if (className === 'TTree' || className === 'TNtuple') return { text: 'TREE', cls: 'badge-tree' };
  return { text: className.slice(0, 5), cls: 'badge-other' };
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function keysToChildren(
  fileId: string,
  fileName: string,
  parentPath: string,
  parentDisplayPath: string,
  keys: any[]
): TreeNode[] {
  const visibleKeys = keys.filter(
    (k) => k.fName !== 'StreamerInfo' && k.fClassName !== 'TProcessID'
  );
  const nameCounts = new Map<string, number>();
  for (const k of visibleKeys) {
    nameCounts.set(k.fName, (nameCounts.get(k.fName) ?? 0) + 1);
  }

  return visibleKeys.map((k, idx) => {
    const hasDup = (nameCounts.get(k.fName) ?? 0) > 1;
    const keyWithCycle = `${k.fName};${k.fCycle}`;
    const displayName = hasDup ? keyWithCycle : k.fName;
    const fullPath = parentPath ? `${parentPath}/${keyWithCycle}` : keyWithCycle;
    const displayPath = parentDisplayPath ? `${parentDisplayPath}/${displayName}` : displayName;
    const cls: string = k.fClassName || 'TObject';
    return {
      id: `${fileId}::${fullPath}::${idx}`,
      fileId,
      fileName,
      name: displayName,
      title: k.fTitle || '',
      className: cls,
      rootPath: fullPath,
      displayPath,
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
  parentDisplayPath: string,
  colObj: any
): TreeNode[] {
  const arr: any[] = colObj?.arr ?? colObj?.fFolders?.arr ?? [];
  return arr
    .filter((item) => item && typeof item === 'object')
    .map((item, idx) => {
      const cls: string = item._typename || 'TObject';
      const itemName: string = item.fName || `${cls}_${idx}`;
      const fullPath = `${parentPath}/${itemName}[${idx}]`;
      const displayPath = parentDisplayPath ? `${parentDisplayPath}/${itemName}` : itemName;
      const isCont = isContainerClass(cls);
      return {
        id: `${fileId}::mem::${fullPath}::${idx}`,
        fileId,
        fileName,
        name: itemName,
        title: item.fTitle || '',
        className: cls,
        rootPath: fullPath,
        displayPath,
        inMemoryObj: item,
        isContainer: isCont,
        expanded: false,
        loaded: !isCont,
        children: [],
      };
    });
}

async function addOrUpdateFile(desc: RootFileDescriptor, autoExpand = true): Promise<void> {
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
    displayPath: desc.fsPath,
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
    rootNode.children = keysToChildren(desc.id, desc.name, '', '', tfile.fKeys ?? []);
    rootNode.loaded = true;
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
        node.children = collectionToChildren(
          node.fileId,
          node.fileName,
          node.rootPath,
          node.displayPath,
          node.inMemoryObj
        );
        node.loaded = true;
      } else {
        const obj = await fileState.tfile.readObject(node.rootPath);
        if (obj?.fKeys) {
          node.children = keysToChildren(
            node.fileId,
            node.fileName,
            node.rootPath,
            node.displayPath,
            obj.fKeys
          );
        } else if (obj?.arr || obj?.fFolders?.arr) {
          node.children = collectionToChildren(
            node.fileId,
            node.fileName,
            node.rootPath,
            node.displayPath,
            obj
          );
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
        await new Promise((r) => setTimeout(r, 10));
        unpacked = unpackTHnSparse(obj);
        sparseCache.set(cacheKey, unpacked);
      }
      hideToast();
      await sparsePanel.open(unpacked, node.fileName, node.displayPath, cacheKey);
      return;
    }

    hideToast();
    const label = buildDisplayLabel(node);
    const useSame = forceSame || sameMode;
    if (useSame && overlayManager.hasItems()) {
      await overlayManager.drawSame(obj, {
        label,
        fileName: node.fileName,
        rootPath: node.displayPath,
      });
    } else {
      // Plot without "same" -> automatically opens in a new tab (reusing current tab if blank)
      await overlayManager.drawSingle(
        obj,
        {
          label,
          fileName: node.fileName,
          rootPath: node.displayPath,
        },
        true
      );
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
    node.className.toLowerCase().includes(q) ||
    node.displayPath.toLowerCase().includes(q)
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
    sameBtn.title = 'Overlay onto active tab (Draw("same"))';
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

function renderTabBar(): void {
  const tabs = overlayManager.getTabs();
  const activeTab = overlayManager.getActiveTab();
  tabBar.innerHTML = '';

  for (const tab of tabs) {
    const el = document.createElement('div');
    el.className = `plot-tab ${tab.id === activeTab.id ? 'active' : ''}`;

    if (tab.items.length > 0) {
      const first = tab.items[0];
      const extra =
        tab.items.length > 1
          ? `+ ${tab.items.length - 1} overlaid histogram(s)`
          : undefined;
      attachPathTooltip(el, first.fileName, first.rootPath, extra);
    }

    const label = document.createElement('span');
    label.className = 'plot-tab-title';
    label.textContent = tab.title;
    el.appendChild(label);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'plot-tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = 'Close tab';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      void overlayManager.closeTab(tab.id);
    });
    el.appendChild(closeBtn);

    el.addEventListener('click', () => {
      void overlayManager.switchTab(tab.id);
    });
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        void overlayManager.closeTab(tab.id);
      }
    });

    tabBar.appendChild(el);
  }

  const addBtn = document.createElement('button');
  addBtn.className = 'plot-tab-add';
  addBtn.textContent = '+';
  addBtn.title = 'Open a new empty plot tab';
  addBtn.addEventListener('click', () => {
    void overlayManager.createNewTab();
  });
  tabBar.appendChild(addBtn);
}

function syncToolbarWithActiveTab(): void {
  const opts = overlayManager.options;
  const rebin = overlayManager.rebinState;
  const kind = overlayManager.getActivePlotKind();

  chkNormalize.checked = opts.normalizeArea;
  inputNormArea.value = String(opts.targetArea);
  inputNormArea.disabled = !opts.normalizeArea;
  chkNormWidth.checked = opts.normalizeUseWidth;
  chkNormWidth.disabled = !opts.normalizeArea;

  btnLegend.classList.toggle('active', opts.showLegend);
  btnStats.classList.toggle('active', opts.showStats);

  // Rebin controls: enabled for 1D and 2D histograms
  const canRebin = kind === '1d' || kind === '2d';
  const is2D = kind === '2d';

  inputRebinX.disabled = !canRebin;
  inputRebinY.disabled = !is2D;
  inputRebinY.classList.toggle('hidden', !is2D);
  rebinYSep.classList.toggle('hidden', !is2D);
  btnRebinApply.disabled = !canRebin;
  btnRebinUndo.disabled = !canRebin || rebin.history.length === 0;
  btnRebinReset.disabled = !canRebin || (rebin.rebinX === 1 && rebin.rebinY === 1);

  if (canRebin && (rebin.rebinX > 1 || rebin.rebinY > 1)) {
    rebinStatus.textContent = is2D ? `${rebin.rebinX}×${rebin.rebinY}` : `${rebin.rebinX}×`;
    rebinStatus.classList.remove('hidden');
  } else {
    rebinStatus.classList.add('hidden');
  }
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

    const colorDot = document.createElement('button');
    colorDot.className = 'color-swatch';
    colorDot.style.backgroundColor = rootColorToCss(item.color);
    colorDot.title = `Color: ${rootColorToName(item.color)} — click to change color or legend label`;
    colorDot.addEventListener('click', (e) => {
      e.stopPropagation();
      colorPicker.open(colorDot, item.color, item.label, {
        onSelectColor: (pickedColor) => {
          void overlayManager.setItemColor(item.id, pickedColor);
        },
        onChangeLabel: (newLabel) => {
          void overlayManager.setItemLabel(item.id, newLabel);
        },
      });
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
    const extra =
      item.rawIntegral !== undefined
        ? `Integral = ${item.rawIntegral.toPrecision(6)}`
        : undefined;
    attachPathTooltip(lbl, item.fileName, item.rootPath, extra);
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

// Rebinning controls (TH1 & TH2 with Undo, Reset, and non-divisor warning)
btnRebinApply.addEventListener('click', async () => {
  const fx = Math.max(1, parseInt(inputRebinX.value, 10) || 1);
  const fy = Math.max(1, parseInt(inputRebinY.value, 10) || 1);
  const res = await overlayManager.applyRebin(fx, fy);
  if (res.warning) {
    showToast(`Warning: ${res.warning}`, 'warning');
  }
});

inputRebinX.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') btnRebinApply.click();
});
inputRebinY.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') btnRebinApply.click();
});

btnRebinUndo.addEventListener('click', () => {
  void overlayManager.undoRebin();
});

btnRebinReset.addEventListener('click', () => {
  void overlayManager.resetRebin();
});

function wireToggle(btn: HTMLElement, key: 'showLegend' | 'showStats'): void {
  btn.addEventListener('click', () => {
    const next = !overlayManager.options[key];
    void overlayManager.updateOptions({ [key]: next });
  });
}

wireToggle(btnLegend, 'showLegend');
wireToggle(btnStats, 'showStats');

btnClear.addEventListener('click', () => {
  void overlayManager.clear();
});

// Copy to Clipboard (PNG / SVG)
btnCopyPng.addEventListener('click', async () => {
  try {
    const blob = await overlayManager.exportPngBlob();
    if (!blob) {
      showToast('Nothing plotted to copy.', true);
      return;
    }
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
      showToast('PNG clipboard API unavailable in this environment — use Save PNG instead.', true);
      return;
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showToast('Copied plot PNG to clipboard!');
  } catch (err) {
    showToast(
      `Copy PNG failed (${err instanceof Error ? err.message : String(err)}). Try Copy SVG or Save PNG.`,
      true
    );
  }
});

btnCopySvg.addEventListener('click', async () => {
  const svg = overlayManager.exportSvg();
  if (!svg) {
    showToast('Nothing plotted to copy.', true);
    return;
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(svg);
    } else {
      vscode.postMessage({ type: 'copyText', text: svg });
    }
    showToast('Copied plot SVG to clipboard!');
  } catch {
    vscode.postMessage({ type: 'copyText', text: svg });
    showToast('Copied plot SVG to clipboard!');
  }
});

// Export dropdown menu (PNG, SVG, CSV, Matplotlib Python)
function sanitizeFilename(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'root_plot';
}

function getSuggestedBaseName(): string {
  const tab = overlayManager.getActiveTab();
  return sanitizeFilename(tab.items[0]?.label || tab.title || 'root_plot');
}

btnExportMenu.addEventListener('click', (e) => {
  e.stopPropagation();
  exportMenu.classList.toggle('hidden');
});

document.addEventListener('mousedown', (e) => {
  if (!exportDropdown.contains(e.target as Node)) {
    exportMenu.classList.add('hidden');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    exportMenu.classList.add('hidden');
  }
});

exportMenu.querySelectorAll('.dropdown-item').forEach((itemBtn) => {
  itemBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    exportMenu.classList.add('hidden');
    const kind = (itemBtn as HTMLElement).dataset.export as 'png' | 'svg' | 'csv' | 'py';
    const base = getSuggestedBaseName();

    if (kind === 'svg') {
      const svg = overlayManager.exportSvg();
      if (!svg) {
        showToast('Nothing plotted to export.', true);
        return;
      }
      vscode.postMessage({
        type: 'saveFile',
        kind: 'svg',
        suggestedName: `${base}.svg`,
        data: svg,
        isBase64: false,
      });
    } else if (kind === 'png') {
      try {
        const pngBase64 = await overlayManager.exportPngBase64();
        if (!pngBase64) {
          showToast('Nothing plotted to export.', true);
          return;
        }
        vscode.postMessage({
          type: 'saveFile',
          kind: 'png',
          suggestedName: `${base}.png`,
          data: pngBase64,
          isBase64: true,
        });
      } catch (err) {
        showToast(`PNG export failed: ${err instanceof Error ? err.message : String(err)}`, true);
      }
    } else if (kind === 'csv') {
      const csv = overlayManager.exportCsv();
      if (!csv) {
        showToast('No TH1, TH2, or TGraph active to export as CSV.', true);
        return;
      }
      vscode.postMessage({
        type: 'saveFile',
        kind: 'csv',
        suggestedName: `${base}.csv`,
        data: csv,
        isBase64: false,
      });
    } else if (kind === 'py') {
      const py = overlayManager.exportMatplotlibPython();
      if (!py) {
        showToast('No TH1, TH2, or TGraph active to export as Matplotlib script.', true);
        return;
      }
      vscode.postMessage({
        type: 'saveFile',
        kind: 'py',
        suggestedName: `${base}_plot.py`,
        data: py,
        isBase64: false,
      });
    }
  });
});

// Drag-and-drop .root files onto the viewer (from VS Code Explorer [hold Shift] or OS File Manager)
let dragDepth = 0;

function extractDroppedUris(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  const results: string[] = [];

  const uriList = dt.getData('text/uri-list') || dt.getData('application/vnd.code.uri-list');
  if (uriList) {
    for (const line of uriList.split(/\r?\n/)) {
      const t = line.trim();
      if (t && !t.startsWith('#')) {
        results.push(t);
      }
    }
  }

  if (results.length === 0 && dt.files && dt.files.length > 0) {
    for (const f of Array.from(dt.files)) {
      const fsPath = (f as any).path;
      if (typeof fsPath === 'string' && fsPath.length > 0) {
        results.push(fsPath);
      }
    }
  }

  if (results.length === 0) {
    const plain = dt.getData('text/plain');
    if (plain) {
      for (const line of plain.split(/\r?\n/)) {
        const t = line.trim();
        if (t && (t.endsWith('.root') || t.includes('://'))) {
          results.push(t);
        }
      }
    }
  }

  return Array.from(new Set(results));
}

window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  dropOverlay.classList.remove('hidden');
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) {
    e.dataTransfer.dropEffect = 'copy';
  }
});

window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    dropOverlay.classList.add('hidden');
  }
});

window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.classList.add('hidden');
  const uris = extractDroppedUris(e.dataTransfer);
  if (uris.length === 0) {
    showToast(
      'Could not read dropped file path. Tip: hold Shift while dragging from VS Code Explorer, or right-click → "Add to Active Viewer".',
      'warning'
    );
    return;
  }
  vscode.postMessage({ type: 'addFileUris', uris });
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

// Render initial blank tab bar & toolbar state
renderTabBar();
syncToolbarWithActiveTab();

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

vscode.postMessage({ type: 'ready' });
