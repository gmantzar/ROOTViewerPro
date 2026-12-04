import {
  draw,
  cleanup,
  clone,
  create,
  resize,
  clTLegend,
  clTLegendEntry,
  getElementPadPainter,
  gStyle,
} from 'jsroot';
import { rebin1DInPlace, rebin2DInPlace } from '../shared/rebin';
import {
  ExportableHistogram,
  ExportContext,
  generateCsv,
  generateMatplotlibPython,
} from '../shared/exportData';
import { DEFAULT_OVERLAY_COLOR_SEQUENCE, rootColorToCss } from './colorPicker';

export type DrawableKind = '1d' | '2d' | 'graph' | 'canvas' | 'other';

export interface OverlayItem {
  id: string;
  label: string;
  fileName: string;
  rootPath: string;
  sourceInfo: string;
  rawObj: any;
  kind: DrawableKind;
  drawOpt: string;
  color: number;
  lineWidth: number;
  markerStyle: number;
  visible: boolean;
  rawIntegral?: number;
}

export interface PlotDisplayOptions {
  normalizeArea: boolean;
  targetArea: number;
  normalizeUseWidth: boolean;
  showLegend: boolean;
  showStats: boolean;
}

export interface RebinState {
  rebinX: number;
  rebinY: number;
  history: Array<{ rebinX: number; rebinY: number }>;
}

export interface PlotTab {
  id: string;
  title: string;
  items: OverlayItem[];
  options: PlotDisplayOptions;
  rebin: RebinState;
  /** Remember JSROOT's built-in log & grid state across re-renders (rebin/norm/tab switch) */
  padLog: { x: boolean; y: boolean; z: boolean };
  padGrid: { x: boolean; y: boolean };
  /** Optional key tying this tab to a specific THnSparse object */
  sparseKey?: string;
}

const MARKER_STYLES = [20, 21, 22, 23, 24, 25, 26, 28, 33, 34];

export function classifyObject(obj: any): DrawableKind {
  const t: string = obj?._typename ?? '';
  if (t.startsWith('TH1') || (t.startsWith('TProfile') && !t.startsWith('TProfile2') && !t.startsWith('TProfile3'))) {
    return '1d';
  }
  if (t.startsWith('TH2') || t.startsWith('TProfile2')) {
    return '2d';
  }
  if (t.startsWith('TGraph')) {
    return 'graph';
  }
  if (t === 'TCanvas' || t === 'TPad') {
    return 'canvas';
  }
  return 'other';
}

export function defaultDrawOptFor(kind: DrawableKind): string {
  switch (kind) {
    case '1d':
      return 'hist';
    case '2d':
      return 'colz';
    case 'graph':
      return 'AP';
    default:
      return '';
  }
}

function defaultDisplayOptions(): PlotDisplayOptions {
  return {
    normalizeArea: false,
    targetArea: 1,
    normalizeUseWidth: false,
    showLegend: true,
    showStats: true,
  };
}

function defaultRebinState(): RebinState {
  return { rebinX: 1, rebinY: 1, history: [] };
}

function getBinWidth1D(axis: any, bin: number): number {
  const nbins = axis?.fNbins ?? 1;
  if (axis?.fXbins && axis.fXbins.length === nbins + 1) {
    return axis.fXbins[bin] - axis.fXbins[bin - 1];
  }
  return ((axis?.fXmax ?? 1) - (axis?.fXmin ?? 0)) / Math.max(1, nbins);
}

export function computeHistogramIntegral(obj: any, useBinWidth: boolean): number {
  if (!obj || !obj.fArray) {
    return 0;
  }
  const kind = classifyObject(obj);
  const arr = obj.fArray;

  if (kind === '1d') {
    const nx: number = obj.fXaxis?.fNbins ?? Math.max(0, arr.length - 2);
    let sum = 0;
    for (let bx = 1; bx <= nx; bx++) {
      const val = arr[bx] ?? 0;
      sum += useBinWidth ? val * getBinWidth1D(obj.fXaxis, bx) : val;
    }
    return sum;
  }

  if (kind === '2d') {
    const nx: number = obj.fXaxis?.fNbins ?? 1;
    const ny: number = obj.fYaxis?.fNbins ?? 1;
    const stride = nx + 2;
    let sum = 0;
    for (let by = 1; by <= ny; by++) {
      const wy = useBinWidth ? getBinWidth1D(obj.fYaxis, by) : 1;
      const rowOff = by * stride;
      for (let bx = 1; bx <= nx; bx++) {
        const wx = useBinWidth ? getBinWidth1D(obj.fXaxis, bx) : 1;
        sum += (arr[rowOff + bx] ?? 0) * wx * wy;
      }
    }
    return sum;
  }

  return 0;
}

/**
 * Deep-clones a ROOT object, applies non-destructive rebinning (TH1 / TH2),
 * and optionally normalizes to `targetArea` with exact fSumw2 propagation.
 */
function prepareDrawableClone(
  item: OverlayItem,
  opts: PlotDisplayOptions,
  rebin: RebinState,
  applyColorStyle: boolean
): any {
  const obj = clone(item.rawObj);

  // 1. Apply rebinning first (before normalization so normalized area stays exact)
  if (item.kind === '1d' && rebin.rebinX > 1) {
    rebin1DInPlace(obj, rebin.rebinX);
  } else if (item.kind === '2d' && (rebin.rebinX > 1 || rebin.rebinY > 1)) {
    rebin2DInPlace(obj, rebin.rebinX, rebin.rebinY);
  }

  // 2. Apply color & line/marker style
  if (applyColorStyle && (item.kind === '1d' || item.kind === 'graph')) {
    obj.fLineColor = item.color;
    obj.fMarkerColor = item.color;
    obj.fLineWidth = item.lineWidth;
    obj.fMarkerStyle = item.markerStyle;
    obj.fFillStyle = 0;
  }

  // 3. Apply area normalization
  if (opts.normalizeArea && (item.kind === '1d' || item.kind === '2d') && obj.fArray) {
    const integral = computeHistogramIntegral(obj, opts.normalizeUseWidth);
    if (integral !== 0 && Number.isFinite(integral)) {
      const target = Number.isFinite(opts.targetArea) && opts.targetArea > 0 ? opts.targetArea : 1;
      const scale = target / integral;
      const len = obj.fArray.length;

      const origArr = obj.fArray;
      const newArr = new Float64Array(len);
      const hasExistingSumw2 = obj.fSumw2 && obj.fSumw2.length === len;
      const newSumw2 = new Float64Array(len);

      for (let i = 0; i < len; i++) {
        const v = origArr[i] ?? 0;
        newArr[i] = v * scale;
        const w2 = hasExistingSumw2 ? obj.fSumw2[i] : Math.abs(v);
        newSumw2[i] = w2 * scale * scale;
      }

      obj.fArray = newArr;
      obj.fSumw2 = newSumw2;
      if (obj.fYaxis && item.kind === '1d') {
        const baseTitle = (obj.fYaxis.fTitle || 'Counts').replace(/\s*\(norm.*\)$/i, '');
        const suffix = opts.normalizeUseWidth
          ? `(norm. area=${target}, /dx)`
          : `(norm. area=${target})`;
        obj.fYaxis.fTitle = `${baseTitle} ${suffix}`;
      }
      obj.fMaximum = -1111;
      obj.fMinimum = -1111;
    }
  }

  return obj;
}

function get1DMinMax(obj: any, logY: boolean): { min: number; max: number } {
  const arr = obj?.fArray;
  if (!arr) return { min: 0, max: 1 };
  const nx: number = obj.fXaxis?.fNbins ?? Math.max(0, arr.length - 2);
  const sw2 = obj.fSumw2 && obj.fSumw2.length === arr.length ? obj.fSumw2 : null;
  let min = Infinity;
  let max = -Infinity;
  for (let bx = 1; bx <= nx; bx++) {
    const v = arr[bx] ?? 0;
    const err = sw2 ? Math.sqrt(Math.max(0, sw2[bx])) : 0;
    const hi = v + err;
    const lo = v - err;
    if (logY) {
      if (v > 0 && v < min) min = v;
      if (hi > 0 && hi > max) max = hi;
    } else {
      if (lo < min) min = lo;
      if (hi > max) max = hi;
    }
  }
  if (!Number.isFinite(min)) min = logY ? 1e-6 : 0;
  if (!Number.isFinite(max)) max = 1;
  return { min, max };
}

export interface DrawItemMeta {
  label: string;
  fileName: string;
  rootPath: string;
  drawOpt?: string;
  sparseKey?: string;
}

export class OverlayManager {
  private tabs: PlotTab[] = [];
  private activeTabId = '';
  private nextItemId = 1;
  private nextTabId = 1;
  private renderToken = 0;

  constructor(
    private readonly plotContainer: HTMLElement,
    private readonly onStateChange: () => void
  ) {
    const first = this.createBlankTab();
    this.tabs.push(first);
    this.activeTabId = first.id;
  }

  private createBlankTab(title = 'New Plot'): PlotTab {
    return {
      id: `tab_${this.nextTabId++}`,
      title,
      items: [],
      options: defaultDisplayOptions(),
      rebin: defaultRebinState(),
      padLog: { x: false, y: false, z: false },
      padGrid: { x: false, y: false },
    };
  }

  getTabs(): readonly PlotTab[] {
    return this.tabs;
  }

  getActiveTab(): PlotTab {
    let tab = this.tabs.find((t) => t.id === this.activeTabId);
    if (!tab) {
      if (this.tabs.length === 0) {
        tab = this.createBlankTab();
        this.tabs.push(tab);
      } else {
        tab = this.tabs[0];
      }
      this.activeTabId = tab.id;
    }
    return tab;
  }

  getItems(): readonly OverlayItem[] {
    return this.getActiveTab().items;
  }

  get options(): PlotDisplayOptions {
    return this.getActiveTab().options;
  }

  get rebinState(): RebinState {
    return this.getActiveTab().rebin;
  }

  hasItems(): boolean {
    return this.getActiveTab().items.length > 0;
  }

  getActivePlotKind(): DrawableKind | null {
    const items = this.getActiveTab().items;
    return items.length > 0 ? items[0].kind : null;
  }

  private snapshotPadLog(): void {
    const padPainter = getElementPadPainter(this.plotContainer);
    const pad = padPainter?.getRootPad();
    if (!pad) return;
    const tab = this.getActiveTab();
    tab.padLog = {
      x: Boolean(pad.fLogx),
      y: Boolean(pad.fLogy),
      z: Boolean(pad.fLogz),
    };
    tab.padGrid = {
      x: Boolean(pad.fGridx),
      y: Boolean(pad.fGridy),
    };
  }

  private refreshTabTitle(tab: PlotTab): void {
    if (tab.items.length === 0) {
      tab.title = 'New Plot';
      return;
    }
    const base = tab.items[0].label;
    tab.title = tab.items.length > 1 ? `${base} (+${tab.items.length - 1})` : base;
  }

  private pickNextStyle(tab: PlotTab): { color: number; markerStyle: number } {
    const used = new Set(tab.items.map((i) => i.color));
    let color = DEFAULT_OVERLAY_COLOR_SEQUENCE.find((c) => !used.has(c));
    if (color === undefined) {
      color = DEFAULT_OVERLAY_COLOR_SEQUENCE[tab.items.length % DEFAULT_OVERLAY_COLOR_SEQUENCE.length];
    }
    const markerStyle = MARKER_STYLES[tab.items.length % MARKER_STYLES.length];
    return { color, markerStyle };
  }

  async createNewTab(): Promise<PlotTab> {
    this.snapshotPadLog();
    const tab = this.createBlankTab();
    this.tabs.push(tab);
    this.activeTabId = tab.id;
    this.onStateChange();
    await this.render();
    return tab;
  }

  async switchTab(tabId: string): Promise<void> {
    if (tabId === this.activeTabId) return;
    if (!this.tabs.some((t) => t.id === tabId)) return;
    this.snapshotPadLog();
    this.activeTabId = tabId;
    this.onStateChange();
    await this.render();
  }

  async closeTab(tabId: string): Promise<void> {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    if (this.tabs.length === 1) {
      // Keep one clean empty tab instead of 0 tabs
      await this.clear();
      return;
    }

    const closingActive = tabId === this.activeTabId;
    this.tabs.splice(idx, 1);
    if (closingActive) {
      const nextIdx = Math.min(idx, this.tabs.length - 1);
      this.activeTabId = this.tabs[nextIdx].id;
    }
    this.onStateChange();
    await this.render();
  }

  /**
   * Draws a single object without "same":
   * - If `openInNewTab` is true and the active tab already has a plot, automatically opens a new tab.
   * - If `replaceInCurrentTab` is desired (e.g. live-updating a THnSparse projection on its own tab), reuses current tab.
   */
  async drawSingle(rawObj: any, meta: DrawItemMeta, openInNewTab = true): Promise<void> {
    this.snapshotPadLog();
    let tab = this.getActiveTab();

    if (openInNewTab && tab.items.length > 0) {
      tab = this.createBlankTab(meta.label);
      this.tabs.push(tab);
      this.activeTabId = tab.id;
    } else {
      // Reset rebinning & log when replacing an unrelated plot
      if (!meta.sparseKey || tab.sparseKey !== meta.sparseKey) {
        tab.rebin = defaultRebinState();
        tab.padLog = { x: false, y: false, z: false };
        tab.padGrid = { x: false, y: false };
      }
    }

    const kind = classifyObject(rawObj);
    const item: OverlayItem = {
      id: `ov_${this.nextItemId++}`,
      label: meta.label,
      fileName: meta.fileName,
      rootPath: meta.rootPath,
      sourceInfo: `${meta.fileName} : ${meta.rootPath}`,
      rawObj,
      kind,
      drawOpt: meta.drawOpt ?? defaultDrawOptFor(kind),
      color: DEFAULT_OVERLAY_COLOR_SEQUENCE[0],
      lineWidth: 2,
      markerStyle: MARKER_STYLES[0],
      visible: true,
      rawIntegral:
        kind === '1d' || kind === '2d'
          ? computeHistogramIntegral(rawObj, false)
          : undefined,
    };

    tab.items = [item];
    tab.sparseKey = meta.sparseKey;
    this.refreshTabTitle(tab);
    this.onStateChange();
    await this.render();
  }

  /**
   * Superimposes onto the currently active tab ("same").
   */
  async drawSame(rawObj: any, meta: DrawItemMeta): Promise<void> {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    const kind = classifyObject(rawObj);

    if (tab.items.length === 0 || tab.items[0].kind === 'canvas' || kind === 'canvas') {
      return this.drawSingle(rawObj, meta, false);
    }

    const { color, markerStyle } = this.pickNextStyle(tab);
    const item: OverlayItem = {
      id: `ov_${this.nextItemId++}`,
      label: meta.label,
      fileName: meta.fileName,
      rootPath: meta.rootPath,
      sourceInfo: `${meta.fileName} : ${meta.rootPath}`,
      rawObj,
      kind,
      drawOpt: meta.drawOpt ?? defaultDrawOptFor(kind),
      color,
      lineWidth: 2,
      markerStyle,
      visible: true,
      rawIntegral:
        kind === '1d' || kind === '2d'
          ? computeHistogramIntegral(rawObj, false)
          : undefined,
    };

    tab.items.push(item);
    this.refreshTabTitle(tab);
    this.onStateChange();
    await this.render();
  }

  async removeItem(id: string): Promise<void> {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    tab.items = tab.items.filter((i) => i.id !== id);
    if (tab.items.length === 0) {
      tab.rebin = defaultRebinState();
      tab.sparseKey = undefined;
    }
    this.refreshTabTitle(tab);
    this.onStateChange();
    await this.render();
  }

  async toggleVisibility(id: string): Promise<void> {
    this.snapshotPadLog();
    const item = this.getActiveTab().items.find((i) => i.id === id);
    if (!item) return;
    item.visible = !item.visible;
    this.onStateChange();
    await this.render();
  }

  async updateItemDrawOpt(id: string, drawOpt: string): Promise<void> {
    this.snapshotPadLog();
    const item = this.getActiveTab().items.find((i) => i.id === id);
    if (!item) return;
    item.drawOpt = drawOpt;
    this.onStateChange();
    await this.render();
  }

  async setItemColor(id: string, rootColor: number): Promise<void> {
    this.snapshotPadLog();
    const item = this.getActiveTab().items.find((i) => i.id === id);
    if (!item) return;
    item.color = rootColor;
    this.onStateChange();
    await this.render();
  }

  async setItemLabel(id: string, newLabel: string): Promise<void> {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    const item = tab.items.find((i) => i.id === id);
    if (!item) return;
    item.label = newLabel;
    this.refreshTabTitle(tab);
    this.onStateChange();
    await this.render();
  }

  async applyRebin(
    factorX: number,
    factorY: number
  ): Promise<{ applied: boolean; warning?: string }> {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    const kind = this.getActivePlotKind();
    if (kind !== '1d' && kind !== '2d') {
      return { applied: false };
    }

    const fx = Math.max(1, Math.floor(factorX));
    const fy = kind === '2d' ? Math.max(1, Math.floor(factorY)) : 1;
    if (fx <= 1 && fy <= 1) {
      return { applied: false };
    }

    const warnings: string[] = [];
    let blocked = false;
    const targetItems = tab.items.filter((i) => i.visible && (i.kind === '1d' || i.kind === '2d'));

    for (const item of targetItems) {
      const origNx: number = item.rawObj?.fXaxis?.fNbins ?? 1;
      const currentNx = Math.max(1, Math.floor(origNx / tab.rebin.rebinX));

      if (fx > 1) {
        if (fx > currentNx) {
          warnings.push(
            `Rebin X=${fx} exceeds current X bins (${currentNx}) on "${item.label}".`
          );
          blocked = true;
        } else if (currentNx % fx !== 0) {
          warnings.push(
            `Rebin X=${fx} is not an exact divisor of current X bins (${currentNx}) on "${item.label}" (${currentNx % fx} remainder bin(s) moved to overflow).`
          );
        }
      }

      if (item.kind === '2d' && fy > 1) {
        const origNy: number = item.rawObj?.fYaxis?.fNbins ?? 1;
        const currentNy = Math.max(1, Math.floor(origNy / tab.rebin.rebinY));
        if (fy > currentNy) {
          warnings.push(
            `Rebin Y=${fy} exceeds current Y bins (${currentNy}) on "${item.label}".`
          );
          blocked = true;
        } else if (currentNy % fy !== 0) {
          warnings.push(
            `Rebin Y=${fy} is not an exact divisor of current Y bins (${currentNy}) on "${item.label}" (${currentNy % fy} remainder bin(s) moved to overflow).`
          );
        }
      }
    }

    if (blocked) {
      return { applied: false, warning: warnings.join(' ') };
    }

    tab.rebin.history.push({ rebinX: tab.rebin.rebinX, rebinY: tab.rebin.rebinY });
    tab.rebin.rebinX *= fx;
    tab.rebin.rebinY *= fy;

    this.onStateChange();
    await this.render();
    return {
      applied: true,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    };
  }

  async undoRebin(): Promise<void> {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    const prev = tab.rebin.history.pop();
    if (!prev) return;
    tab.rebin.rebinX = prev.rebinX;
    tab.rebin.rebinY = prev.rebinY;
    this.onStateChange();
    await this.render();
  }

  async resetRebin(): Promise<void> {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    if (tab.rebin.rebinX === 1 && tab.rebin.rebinY === 1 && tab.rebin.history.length === 0) {
      return;
    }
    tab.rebin = defaultRebinState();
    this.onStateChange();
    await this.render();
  }

  async clear(): Promise<void> {
    const tab = this.getActiveTab();
    tab.items = [];
    tab.rebin = defaultRebinState();
    tab.padLog = { x: false, y: false, z: false };
    tab.padGrid = { x: false, y: false };
    tab.sparseKey = undefined;
    this.refreshTabTitle(tab);
    cleanup(this.plotContainer);
    this.plotContainer.innerHTML = '';
    this.onStateChange();
  }

  async updateOptions(partial: Partial<PlotDisplayOptions>): Promise<void> {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    Object.assign(tab.options, partial);
    this.onStateChange();
    if (tab.items.length > 0) {
      await this.render();
    }
  }

  handleResize(): void {
    if (this.hasItems()) {
      resize(this.plotContainer);
    }
  }

  async render(): Promise<void> {
    const token = ++this.renderToken;
    const tab = this.getActiveTab();
    cleanup(this.plotContainer);
    this.plotContainer.innerHTML = '';

    const visibleItems = tab.items.filter((i) => i.visible);
    if (visibleItems.length === 0) {
      return;
    }

    gStyle.fOptStat = tab.options.showStats ? 1111 : 0;

    const multiOverlay = visibleItems.length > 1;
    const prepared = visibleItems.map((item) =>
      prepareDrawableClone(item, tab.options, tab.rebin, multiOverlay || item.kind === '1d')
    );

    // Auto-scale global Y-axis when overlaying multiple 1D histograms
    const all1D = visibleItems.every((i) => i.kind === '1d');
    if (multiOverlay && all1D) {
      let gMin = Infinity;
      let gMax = -Infinity;
      for (const h of prepared) {
        const { min, max } = get1DMinMax(h, tab.padLog.y);
        if (min < gMin) gMin = min;
        if (max > gMax) gMax = max;
      }
      if (Number.isFinite(gMin) && Number.isFinite(gMax) && gMax > gMin) {
        if (tab.padLog.y) {
          prepared[0].fMinimum = Math.max(gMin * 0.5, 1e-12);
          prepared[0].fMaximum = gMax * 2.5;
        } else {
          const span = gMax - gMin;
          prepared[0].fMinimum = gMin >= 0 ? 0 : gMin - span * 0.08;
          prepared[0].fMaximum = gMax + span * 0.14;
        }
      }
    }

    const firstOpt = this.buildDrawOpt(visibleItems[0], false);
    await draw(this.plotContainer, prepared[0], firstOpt);
    if (token !== this.renderToken) return;

    for (let i = 1; i < visibleItems.length; i++) {
      const sameOpt = this.buildDrawOpt(visibleItems[i], true);
      await draw(this.plotContainer, prepared[i], sameOpt);
      if (token !== this.renderToken) return;
    }

    const legendEligible = visibleItems.some((i) => i.kind === '1d' || i.kind === 'graph');
    if (legendEligible && tab.options.showLegend) {
      const leg = create(clTLegend);
      const rows = visibleItems.length;
      const height = Math.min(0.45, Math.max(0.08, rows * 0.055 + 0.03));
      leg.fX1NDC = 0.56;
      leg.fX2NDC = 0.89;
      leg.fY2NDC = tab.options.showStats ? 0.72 : 0.88;
      leg.fY1NDC = Math.max(0.28, leg.fY2NDC - height);
      leg.fFillColor = 0;
      leg.fFillStyle = 1001;
      leg.fBorderSize = 1;
      leg.fTextSize = 0.03;
      leg.fTextFont = 42;

      for (let i = 0; i < visibleItems.length; i++) {
        const item = visibleItems[i];
        const entry = create(clTLegendEntry);
        entry.fObject = prepared[i];
        entry.fLabel = item.label;
        const optLower = item.drawOpt.toLowerCase();
        entry.fOption = optLower.includes('p') ? 'lp' : optLower.includes('e') ? 'lep' : 'l';
        entry.fLineColor = item.color;
        entry.fMarkerColor = item.color;
        entry.fMarkerStyle = item.markerStyle;
        entry.fLineWidth = item.lineWidth;
        leg.fPrimitives.Add(entry);
      }
      await draw(this.plotContainer, leg, '');
      if (token !== this.renderToken) return;
    }

    // Preserve any JSROOT built-in log scale or grid the user toggled on this tab
    const padPainter = getElementPadPainter(this.plotContainer);
    if (padPainter) {
      const pad = padPainter.getRootPad();
      if (pad) {
        const needsRedraw =
          tab.padGrid.x || tab.padGrid.y || tab.padLog.x || tab.padLog.y || tab.padLog.z;
        if (needsRedraw) {
          pad.fGridx = tab.padGrid.x ? 1 : 0;
          pad.fGridy = tab.padGrid.y ? 1 : 0;
          pad.fLogx = tab.padLog.x ? 1 : 0;
          pad.fLogy = tab.padLog.y ? 1 : 0;
          pad.fLogz = tab.padLog.z ? 1 : 0;
          await padPainter.redrawPadSnap();
        }
      }
    }
  }

  private buildDrawOpt(item: OverlayItem, isSame: boolean): string {
    let opt = (item.drawOpt || '').trim();
    if (isSame && !/\bsame\b/i.test(opt)) {
      opt = opt ? `${opt} same` : 'same';
    }
    return opt;
  }

  private buildExportBundle(): { items: ExportableHistogram[]; ctx: ExportContext } | null {
    this.snapshotPadLog();
    const tab = this.getActiveTab();
    const visibleHists = tab.items.filter(
      (i) => i.visible && (i.kind === '1d' || i.kind === '2d')
    );
    if (visibleHists.length === 0) {
      return null;
    }
    const multiOverlay = visibleHists.length > 1;
    const items: ExportableHistogram[] = visibleHists.map((item) => ({
      label: item.label,
      fileName: item.fileName,
      rootPath: item.rootPath,
      kind: item.kind === '2d' ? '2d' : '1d',
      drawOpt: item.drawOpt,
      colorCss: rootColorToCss(item.color),
      obj: prepareDrawableClone(item, tab.options, tab.rebin, multiOverlay || item.kind === '1d'),
    }));
    const ctx: ExportContext = {
      rebinX: tab.rebin.rebinX,
      rebinY: tab.rebin.rebinY,
      normalized: tab.options.normalizeArea,
      targetArea: tab.options.targetArea,
      useBinWidth: tab.options.normalizeUseWidth,
      logX: tab.padLog.x,
      logY: tab.padLog.y,
      logZ: tab.padLog.z,
      grid: tab.padGrid.x || tab.padGrid.y,
      showLegend: tab.options.showLegend,
    };
    return { items, ctx };
  }

  exportCsv(): string | null {
    const bundle = this.buildExportBundle();
    if (!bundle) return null;
    return generateCsv(bundle.items, bundle.ctx);
  }

  exportMatplotlibPython(): string | null {
    const bundle = this.buildExportBundle();
    if (!bundle) return null;
    return generateMatplotlibPython(bundle.items, bundle.ctx);
  }

  exportSvg(): string | null {
    const svg = this.plotContainer.querySelector('svg');
    if (!svg) return null;
    const cloned = svg.cloneNode(true) as SVGSVGElement;
    if (!cloned.getAttribute('xmlns')) {
      cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    }
    return new XMLSerializer().serializeToString(cloned);
  }

  async exportPngBlob(): Promise<Blob | null> {
    const svgStr = this.exportSvg();
    if (!svgStr) return null;

    const svgEl = this.plotContainer.querySelector('svg');
    const rect = svgEl?.getBoundingClientRect();
    const width = Math.max(800, Math.round((rect?.width ?? 900) * 2));
    const height = Math.max(500, Math.round((rect?.height ?? 600) * 2));

    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      return await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png')
      );
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async exportPngBase64(): Promise<string | null> {
    const pngBlob = await this.exportPngBlob();
    if (!pngBlob) return null;
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const dataUrl = String(reader.result ?? '');
        resolve(dataUrl.replace(/^data:image\/png;base64,/, ''));
      };
      reader.onerror = reject;
      reader.readAsDataURL(pngBlob);
    });
  }
}
