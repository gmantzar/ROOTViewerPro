import {
  draw,
  cleanup,
  clone,
  create,
  resize,
  clTLegend,
  clTLegendEntry,
  clTPaveStats,
  getElementCanvPainter,
  getElementMainPainter,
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

export type DrawableKind = '1d' | '2d' | 'graph' | 'graph2d' | 'multigraph' | 'canvas' | 'other';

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
  /** True once user explicitly picked a color (or when auto-colored in multi-overlay) */
  colorCustomized: boolean;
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

export interface NdcBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PadViewState {
  logX: number;
  logY: number;
  logZ: number;
  gridX: boolean;
  gridY: boolean;
  tickX: number;
  tickY: number;
  zoomX: [number, number] | null;
  zoomY: [number, number] | null;
  zoomZ: [number, number] | null;
  legendNdc: NdcBox | null;
  statsNdc: NdcBox | null;
}

export interface PlotTab {
  id: string;
  title: string;
  items: OverlayItem[];
  options: PlotDisplayOptions;
  rebin: RebinState;
  /** Preserves zoom, log scale, grid, ticks, and dragged Legend/Stats positions */
  padState: PadViewState;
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
  if (t === 'TMultiGraph') {
    return 'multigraph';
  }
  if (t.startsWith('TGraph2D')) {
    return 'graph2d';
  }
  if (t === 'TGraphPolar' || t === 'TGraphPolargram' || t === 'TGraphTime') {
    return 'other';
  }
  if (
    t.startsWith('TGraph') ||
    t === 'TCutG' ||
    t.startsWith('RooHist') ||
    t.startsWith('RooCurve')
  ) {
    return 'graph';
  }
  if (t === 'TCanvas' || t === 'TPad') {
    return 'canvas';
  }
  return 'other';
}

export function defaultDrawOptFor(kind: DrawableKind, obj?: any): string {
  switch (kind) {
    case '1d':
      return 'hist';
    case '2d':
      return 'colz';
    case 'graph': {
      const t: string = obj?._typename ?? '';
      // Plain TGraph: show both line and markers; error graphs: axes + markers + error bars
      if (t === 'TGraph' || t === 'TCutG' || t.startsWith('RooCurve')) {
        return 'ALP';
      }
      return 'AP';
    }
    case 'graph2d':
      return 'colz';
    case 'multigraph':
      return 'A';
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

function defaultPadState(): PadViewState {
  return {
    logX: 0,
    logY: 0,
    logZ: 0,
    gridX: false,
    gridY: false,
    tickX: 0,
    tickY: 0,
    zoomX: null,
    zoomY: null,
    zoomZ: null,
    legendNdc: null,
    statsNdc: null,
  };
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

function applyColorToGraphOrHist(obj: any, color: number, lineWidth: number, markerStyle: number, kind: DrawableKind): void {
  obj.fLineColor = color;
  obj.fMarkerColor = color;
  if (kind === '1d') {
    obj.fLineWidth = lineWidth;
    obj.fMarkerStyle = markerStyle;
    obj.fFillStyle = 0;
  } else if (kind === 'graph') {
    obj.fLineWidth = Math.max(1, obj.fLineWidth || lineWidth);
    // Preserve custom marker styles saved in the ROOT file; only upgrade invisible 1-pixel dot (<=1)
    if (!obj.fMarkerStyle || obj.fMarkerStyle <= 1) {
      obj.fMarkerStyle = markerStyle;
      obj.fMarkerSize = Math.max(0.9, obj.fMarkerSize || 1);
    }
    // Also update TGraphMultiErrors per-error-set line colors when present
    if (Array.isArray(obj.fAttLine)) {
      for (const att of obj.fAttLine) {
        if (att && typeof att === 'object') {
          att.fLineColor = color;
        }
      }
    }
  }
}

/**
 * Deep-clones a ROOT object, applies non-destructive rebinning (TH1 / TH2),
 * ensures visible styling for TGraphs, and optionally normalizes to `targetArea`.
 */
function prepareDrawableClone(
  item: OverlayItem,
  opts: PlotDisplayOptions,
  rebin: RebinState,
  multiOverlay: boolean
): any {
  const obj = clone(item.rawObj);

  // 1. Apply rebinning first (before normalization so normalized area stays exact)
  if (item.kind === '1d' && rebin.rebinX > 1) {
    rebin1DInPlace(obj, rebin.rebinX);
  } else if (item.kind === '2d' && (rebin.rebinX > 1 || rebin.rebinY > 1)) {
    rebin2DInPlace(obj, rebin.rebinX, rebin.rebinY);
  }

  // 2. Apply color & marker visibility
  const applyColor = multiOverlay || item.colorCustomized || item.kind === '1d';
  if (applyColor && (item.kind === '1d' || item.kind === 'graph')) {
    applyColorToGraphOrHist(obj, item.color, item.lineWidth, item.markerStyle, item.kind);
  } else if (item.kind === 'graph') {
    // Even on single uncustomized TGraphs, upgrade invisible 1-px dot markers when drawing points
    if ((!obj.fMarkerStyle || obj.fMarkerStyle <= 1) && /p/i.test(item.drawOpt)) {
      obj.fMarkerStyle = item.markerStyle;
      obj.fMarkerSize = Math.max(0.9, obj.fMarkerSize || 1);
    }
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

interface Bounds2D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

function get1DBounds(obj: any, logY: boolean): Bounds2D {
  const arr = obj?.fArray;
  const minX: number = obj?.fXaxis?.fXmin ?? 0;
  const maxX: number = obj?.fXaxis?.fXmax ?? 1;
  if (!arr) return { minX, maxX, minY: 0, maxY: 1 };
  const nx: number = obj.fXaxis?.fNbins ?? Math.max(0, arr.length - 2);
  const sw2 = obj.fSumw2 && obj.fSumw2.length === arr.length ? obj.fSumw2 : null;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let bx = 1; bx <= nx; bx++) {
    const v = arr[bx] ?? 0;
    const err = sw2 ? Math.sqrt(Math.max(0, sw2[bx])) : 0;
    const hi = v + err;
    const lo = v - err;
    if (logY) {
      if (v > 0 && v < minY) minY = v;
      if (hi > 0 && hi > maxY) maxY = hi;
    } else {
      if (lo < minY) minY = lo;
      if (hi > maxY) maxY = hi;
    }
  }
  if (!Number.isFinite(minY)) minY = logY ? 1e-6 : 0;
  if (!Number.isFinite(maxY)) maxY = 1;
  return { minX, maxX, minY, maxY };
}

function getGraphBounds(obj: any, logY: boolean): Bounds2D {
  const n: number = obj?.fNpoints ?? obj?.fX?.length ?? 0;
  const fx = obj?.fX ?? [];
  const fy = obj?.fY ?? [];
  const fEX = obj?.fEX;
  const fEY = obj?.fEY;
  const fEXlow = obj?.fEXlow ?? obj?.fExL;
  const fEXhigh = obj?.fEXhigh ?? obj?.fExH;
  const fEYlow = obj?.fEYlow ?? (Array.isArray(obj?.fEyL) ? obj.fEyL[0]?.fArray ?? obj.fEyL[0] : undefined);
  const fEYhigh = obj?.fEYhigh ?? (Array.isArray(obj?.fEyH) ? obj.fEyH[0]?.fArray ?? obj.fEyH[0] : undefined);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i++) {
    const x = fx[i];
    const y = fy[i];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const exl = fEXlow ? (fEXlow[i] ?? 0) : fEX ? (fEX[i] ?? 0) : 0;
    const exh = fEXhigh ? (fEXhigh[i] ?? 0) : fEX ? (fEX[i] ?? 0) : 0;
    const eyl = fEYlow ? (fEYlow[i] ?? 0) : fEY ? (fEY[i] ?? 0) : 0;
    const eyh = fEYhigh ? (fEYhigh[i] ?? 0) : fEY ? (fEY[i] ?? 0) : 0;

    if (x - exl < minX) minX = x - exl;
    if (x + exh > maxX) maxX = x + exh;
    if (logY) {
      if (y > 0 && y < minY) minY = y;
      if (y + eyh > 0 && y + eyh > maxY) maxY = y + eyh;
    } else {
      if (y - eyl < minY) minY = y - eyl;
      if (y + eyh > maxY) maxY = y + eyh;
    }
  }

  if (!Number.isFinite(minX)) minX = 0;
  if (!Number.isFinite(maxX)) maxX = 1;
  if (!Number.isFinite(minY)) minY = logY ? 1e-6 : 0;
  if (!Number.isFinite(maxY)) maxY = 1;
  return { minX, maxX, minY, maxY };
}

function pickInitialColorForSingle(rawObj: any, kind: DrawableKind): number {
  if (kind === 'graph') {
    const c = rawObj?.fLineColor || rawObj?.fMarkerColor;
    if (typeof c === 'number' && c > 0) {
      return c;
    }
  }
  return DEFAULT_OVERLAY_COLOR_SEQUENCE[0];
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
  /** Maps active tab's OverlayItem.id -> live JSROOT painter & object for zero-reset in-place updates */
  private liveItemMap = new Map<string, { painter: any; obj: any; legendEntry?: any }>();
  private liveLegendPainter: any = null;
  private livePadPainter: any = null;

  private getLivePadPainter(): any {
    return (
      this.livePadPainter ??
      getElementCanvPainter(this.plotContainer) ??
      getElementMainPainter(this.plotContainer)?.getPadPainter?.() ??
      null
    );
  }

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
      padState: defaultPadState(),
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

  /**
   * Captures all interactive JSROOT state on the active pad (zoom, log, grid,
   * ticks, and dragged Legend / Stats positions) so edits never reset the view.
   */
  private snapshotPadState(): void {
    const padPainter = this.getLivePadPainter();
    if (!padPainter) return;
    const tab = this.getActiveTab();
    const ps = tab.padState;

    const pad = padPainter.getRootPad();
    if (pad) {
      ps.logX = pad.fLogx ?? 0;
      ps.logY = pad.fLogy ?? 0;
      ps.logZ = pad.fLogz ?? 0;
      ps.gridX = Boolean(pad.fGridx);
      ps.gridY = Boolean(pad.fGridy);
      ps.tickX = pad.fTickx ?? 0;
      ps.tickY = pad.fTicky ?? 0;
    }

    const fp = padPainter.getFramePainter();
    if (fp) {
      const userZoomX = Boolean(fp.zoomChangedInteractive?.('x'));
      const userZoomY = Boolean(fp.zoomChangedInteractive?.('y'));
      const userZoomZ = Boolean(fp.zoomChangedInteractive?.('z'));
      ps.zoomX = userZoomX && fp.zoom_xmin !== fp.zoom_xmax ? [fp.zoom_xmin, fp.zoom_xmax] : null;
      ps.zoomY = userZoomY && fp.zoom_ymin !== fp.zoom_ymax ? [fp.zoom_ymin, fp.zoom_ymax] : null;
      ps.zoomZ = userZoomZ && fp.zoom_zmin !== fp.zoom_zmax ? [fp.zoom_zmin, fp.zoom_zmax] : null;
    }

    const legPainter = padPainter.findPainterFor(null, '', clTLegend);
    const legObj = legPainter?.getObject();
    if (legObj && legObj.fX2NDC > legObj.fX1NDC && legObj.fY2NDC > legObj.fY1NDC) {
      ps.legendNdc = {
        x1: legObj.fX1NDC,
        y1: legObj.fY1NDC,
        x2: legObj.fX2NDC,
        y2: legObj.fY2NDC,
      };
    }

    const statsPainter =
      padPainter.findPainterFor(null, 'stats', clTPaveStats) ??
      padPainter.findPainterFor(null, '', clTPaveStats);
    const statsObj = statsPainter?.getObject();
    if (statsObj && statsObj.fX2NDC > statsObj.fX1NDC && statsObj.fY2NDC > statsObj.fY1NDC) {
      ps.statsNdc = {
        x1: statsObj.fX1NDC,
        y1: statsObj.fY1NDC,
        x2: statsObj.fX2NDC,
        y2: statsObj.fY2NDC,
      };
    }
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
    this.snapshotPadState();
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
    this.snapshotPadState();
    this.activeTabId = tabId;
    this.onStateChange();
    await this.render();
  }

  async closeTab(tabId: string): Promise<void> {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;

    if (this.tabs.length === 1) {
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

  async drawSingle(rawObj: any, meta: DrawItemMeta, openInNewTab = true): Promise<void> {
    this.snapshotPadState();
    let tab = this.getActiveTab();

    if (openInNewTab && tab.items.length > 0) {
      tab = this.createBlankTab(meta.label);
      this.tabs.push(tab);
      this.activeTabId = tab.id;
    } else if (!meta.sparseKey || tab.sparseKey !== meta.sparseKey) {
      tab.rebin = defaultRebinState();
      tab.padState = defaultPadState();
    } else {
      // Live-updating same THnSparse projection: clear old Y/Z zoom if projection changed
      tab.padState.zoomY = null;
      tab.padState.zoomZ = null;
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
      drawOpt: meta.drawOpt ?? defaultDrawOptFor(kind, rawObj),
      color: pickInitialColorForSingle(rawObj, kind),
      colorCustomized: false,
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

  async drawSame(rawObj: any, meta: DrawItemMeta): Promise<void> {
    this.snapshotPadState();
    const tab = this.getActiveTab();
    const kind = classifyObject(rawObj);

    const nonOverlayable = (k: DrawableKind) =>
      k === 'canvas' || k === 'graph2d' || k === 'multigraph';

    if (tab.items.length === 0 || nonOverlayable(tab.items[0].kind) || nonOverlayable(kind)) {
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
      drawOpt: meta.drawOpt ?? defaultDrawOptFor(kind, rawObj),
      color,
      colorCustomized: true,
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
    this.snapshotPadState();
    const tab = this.getActiveTab();
    tab.items = tab.items.filter((i) => i.id !== id);
    if (tab.items.length === 0) {
      tab.rebin = defaultRebinState();
      tab.padState = defaultPadState();
      tab.sparseKey = undefined;
    }
    this.refreshTabTitle(tab);
    this.onStateChange();
    await this.render();
  }

  async toggleVisibility(id: string): Promise<void> {
    this.snapshotPadState();
    const item = this.getActiveTab().items.find((i) => i.id === id);
    if (!item) return;
    item.visible = !item.visible;
    this.onStateChange();
    await this.render();
  }

  async updateItemDrawOpt(id: string, drawOpt: string): Promise<void> {
    this.snapshotPadState();
    const item = this.getActiveTab().items.find((i) => i.id === id);
    if (!item) return;
    item.drawOpt = drawOpt;
    this.onStateChange();
    await this.render();
  }

  /**
   * Updates curve color IN-PLACE without wiping or resetting the pad zoom/view!
   */
  async setItemColor(id: string, rootColor: number): Promise<void> {
    const item = this.getActiveTab().items.find((i) => i.id === id);
    if (!item) return;
    item.color = rootColor;
    item.colorCustomized = true;

    const live = this.liveItemMap.get(id);
    if (live?.painter && live.obj && (item.kind === '1d' || item.kind === 'graph')) {
      applyColorToGraphOrHist(live.obj, rootColor, item.lineWidth, item.markerStyle, item.kind);
      if (live.legendEntry) {
        live.legendEntry.fLineColor = rootColor;
        live.legendEntry.fMarkerColor = rootColor;
      }
      this.onStateChange();
      try {
        await live.painter.redraw();
        if (this.liveLegendPainter) {
          await this.liveLegendPainter.redraw();
        }
        return;
      } catch {
        // Fall through to full state-preserving render if in-place redraw fails
      }
    }

    this.snapshotPadState();
    this.onStateChange();
    await this.render();
  }

  /**
   * Updates legend label IN-PLACE without wiping or resetting the pad zoom/view!
   */
  async setItemLabel(id: string, newLabel: string): Promise<void> {
    const tab = this.getActiveTab();
    const item = tab.items.find((i) => i.id === id);
    if (!item) return;
    item.label = newLabel;
    this.refreshTabTitle(tab);

    const live = this.liveItemMap.get(id);
    if (live?.legendEntry && this.liveLegendPainter) {
      live.legendEntry.fLabel = newLabel;
      this.onStateChange();
      try {
        await this.liveLegendPainter.redraw();
        return;
      } catch {
        // Fall through to state-preserving render
      }
    }

    if (!tab.options.showLegend) {
      // Legend isn't shown, so only UI chips/tabs needed updating — zero canvas redraw needed!
      this.onStateChange();
      return;
    }

    this.snapshotPadState();
    this.onStateChange();
    await this.render();
  }

  async applyRebin(
    factorX: number,
    factorY: number
  ): Promise<{ applied: boolean; warning?: string }> {
    this.snapshotPadState();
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

    // For 1D rebin, Y values scale up by ~fx, so keep X zoom & auto-fit Y
    if (kind === '1d') {
      tab.padState.zoomY = null;
    }

    this.onStateChange();
    await this.render();
    return {
      applied: true,
      warning: warnings.length > 0 ? warnings.join(' ') : undefined,
    };
  }

  async undoRebin(): Promise<void> {
    this.snapshotPadState();
    const tab = this.getActiveTab();
    const prev = tab.rebin.history.pop();
    if (!prev) return;
    tab.rebin.rebinX = prev.rebinX;
    tab.rebin.rebinY = prev.rebinY;
    if (this.getActivePlotKind() === '1d') {
      tab.padState.zoomY = null;
    }
    this.onStateChange();
    await this.render();
  }

  async resetRebin(): Promise<void> {
    this.snapshotPadState();
    const tab = this.getActiveTab();
    if (tab.rebin.rebinX === 1 && tab.rebin.rebinY === 1 && tab.rebin.history.length === 0) {
      return;
    }
    tab.rebin = defaultRebinState();
    if (this.getActivePlotKind() === '1d') {
      tab.padState.zoomY = null;
    }
    this.onStateChange();
    await this.render();
  }

  async clear(): Promise<void> {
    const tab = this.getActiveTab();
    tab.items = [];
    tab.rebin = defaultRebinState();
    tab.padState = defaultPadState();
    tab.sparseKey = undefined;
    this.liveItemMap.clear();
    this.liveLegendPainter = null;
    this.livePadPainter = null;
    this.refreshTabTitle(tab);
    cleanup(this.plotContainer);
    this.plotContainer.innerHTML = '';
    this.onStateChange();
  }

  async updateOptions(partial: Partial<PlotDisplayOptions>): Promise<void> {
    this.snapshotPadState();
    const tab = this.getActiveTab();
    const normChanged =
      (partial.normalizeArea !== undefined && partial.normalizeArea !== tab.options.normalizeArea) ||
      (partial.targetArea !== undefined && partial.targetArea !== tab.options.targetArea) ||
      (partial.normalizeUseWidth !== undefined && partial.normalizeUseWidth !== tab.options.normalizeUseWidth);

    Object.assign(tab.options, partial);

    // When normalization changes, keep X zoom & legend/stats/log, reset only Y zoom so curve isn't off-scale
    if (normChanged) {
      tab.padState.zoomY = null;
    }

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

  private buildLegendObject(
    visibleItems: OverlayItem[],
    prepared: any[],
    tab: PlotTab
  ): { legend: any; entries: any[] } {
    const leg = create(clTLegend);
    const rows = visibleItems.length;
    const defaultHeight = Math.min(0.45, Math.max(0.08, rows * 0.055 + 0.03));

    if (tab.padState.legendNdc) {
      const box = tab.padState.legendNdc;
      leg.fX1NDC = box.x1;
      leg.fX2NDC = box.x2;
      leg.fY2NDC = box.y2;
      leg.fY1NDC = box.y1;
    } else {
      leg.fX1NDC = 0.56;
      leg.fX2NDC = 0.89;
      leg.fY2NDC = tab.options.showStats ? 0.72 : 0.88;
      leg.fY1NDC = Math.max(0.28, leg.fY2NDC - defaultHeight);
    }

    leg.fFillColor = 0;
    leg.fFillStyle = 1001;
    leg.fBorderSize = 1;
    leg.fTextSize = 0.03;
    leg.fTextFont = 42;

    const entries: any[] = [];
    for (let i = 0; i < visibleItems.length; i++) {
      const item = visibleItems[i];
      const obj = prepared[i];
      const entry = create(clTLegendEntry);
      entry.fObject = obj;
      entry.fLabel = item.label;
      const optLower = item.drawOpt.toLowerCase();
      if (item.kind === 'graph') {
        entry.fOption = optLower.includes('l') ? 'lp' : 'pe';
      } else {
        entry.fOption = optLower.includes('p') ? 'lp' : optLower.includes('e') ? 'lep' : 'l';
      }
      entry.fLineColor = obj.fLineColor ?? item.color;
      entry.fMarkerColor = obj.fMarkerColor ?? item.color;
      entry.fMarkerStyle = obj.fMarkerStyle ?? item.markerStyle;
      entry.fLineWidth = obj.fLineWidth ?? item.lineWidth;
      leg.fPrimitives.Add(entry);
      entries.push(entry);
    }

    return { legend: leg, entries };
  }

  async render(): Promise<void> {
    const token = ++this.renderToken;
    const tab = this.getActiveTab();
    this.liveItemMap.clear();
    this.liveLegendPainter = null;
    this.livePadPainter = null;
    cleanup(this.plotContainer);
    this.plotContainer.innerHTML = '';

    const visibleItems = tab.items.filter((i) => i.visible);
    if (visibleItems.length === 0) {
      return;
    }

    gStyle.fOptStat = tab.options.showStats ? 1111 : 0;

    const multiOverlay = visibleItems.length > 1;
    const prepared = visibleItems.map((item) =>
      prepareDrawableClone(item, tab.options, tab.rebin, multiOverlay)
    );

    // Auto-scale global Y (and X for overlaid TGraphs) across all 1D histograms & 1D TGraphs
    const all1DOrGraph = visibleItems.every((i) => i.kind === '1d' || i.kind === 'graph');
    const isLogY = tab.padState.logY > 0;
    if (multiOverlay && all1DOrGraph) {
      let gMinX = Infinity;
      let gMaxX = -Infinity;
      let gMinY = Infinity;
      let gMaxY = -Infinity;

      for (let i = 0; i < visibleItems.length; i++) {
        const b =
          visibleItems[i].kind === 'graph'
            ? getGraphBounds(prepared[i], isLogY)
            : get1DBounds(prepared[i], isLogY);
        if (b.minX < gMinX) gMinX = b.minX;
        if (b.maxX > gMaxX) gMaxX = b.maxX;
        if (b.minY < gMinY) gMinY = b.minY;
        if (b.maxY > gMaxY) gMaxY = b.maxY;
      }

      if (Number.isFinite(gMinY) && Number.isFinite(gMaxY) && gMaxY > gMinY) {
        let minY: number;
        let maxY: number;
        if (isLogY) {
          minY = Math.max(gMinY * 0.5, 1e-12);
          maxY = gMaxY * 2.5;
        } else {
          const span = gMaxY - gMinY;
          minY = gMinY >= 0 && visibleItems[0].kind === '1d' ? 0 : gMinY - span * 0.1;
          maxY = gMaxY + span * 0.14;
        }
        prepared[0].fMinimum = minY;
        prepared[0].fMaximum = maxY;
        // For a TGraph with an embedded fHistogram saved from ROOT, update both fMinimum/fMaximum AND fYaxis/fXaxis limits
        if (visibleItems[0].kind === 'graph' && prepared[0].fHistogram) {
          const fh = prepared[0].fHistogram;
          fh.fMinimum = minY;
          fh.fMaximum = maxY;
          if (fh.fYaxis) {
            fh.fYaxis.fXmin = minY;
            fh.fYaxis.fXmax = maxY;
          }
          if (fh.fXaxis && Number.isFinite(gMinX) && Number.isFinite(gMaxX) && gMaxX > gMinX) {
            const xPad = (gMaxX - gMinX) * 0.05;
            fh.fXaxis.fXmin = gMinX - xPad;
            fh.fXaxis.fXmax = gMaxX + xPad;
          }
        }
      }
    }

    // Draw first object
    const firstOpt = this.buildDrawOpt(visibleItems[0], false);
    const p0 = await draw(this.plotContainer, prepared[0], firstOpt);
    if (token !== this.renderToken) return;
    this.livePadPainter =
      p0?.getPadPainter?.() ??
      getElementCanvPainter(this.plotContainer) ??
      getElementMainPainter(this.plotContainer)?.getPadPainter?.() ??
      null;
    this.liveItemMap.set(visibleItems[0].id, { painter: p0, obj: prepared[0] });

    // Superimpose remaining objects
    for (let i = 1; i < visibleItems.length; i++) {
      const sameOpt = this.buildDrawOpt(visibleItems[i], true);
      const pi = await draw(this.plotContainer, prepared[i], sameOpt);
      if (token !== this.renderToken) return;
      this.liveItemMap.set(visibleItems[i].id, { painter: pi, obj: prepared[i] });
    }

    // Draw TLegend for 1D histograms & 1D graphs
    const legendEligible = visibleItems.some((i) => i.kind === '1d' || i.kind === 'graph');
    if (legendEligible && tab.options.showLegend) {
      const { legend, entries } = this.buildLegendObject(visibleItems, prepared, tab);
      this.liveLegendPainter = await draw(this.plotContainer, legend, '');
      if (token !== this.renderToken) return;
      for (let i = 0; i < visibleItems.length; i++) {
        const rec = this.liveItemMap.get(visibleItems[i].id);
        if (rec) rec.legendEntry = entries[i];
      }
    }

    // Restore pad log, grid, ticks, dragged Stats position, and axis zoom ranges!
    const padPainter = this.getLivePadPainter();
    if (padPainter) {
      const ps = tab.padState;
      const pad = padPainter.getRootPad();
      if (pad) {
        const needsPadRedraw =
          ps.logX || ps.logY || ps.logZ || ps.gridX || ps.gridY || ps.tickX || ps.tickY;
        if (needsPadRedraw) {
          pad.fLogx = ps.logX;
          pad.fLogy = ps.logY;
          pad.fLogz = ps.logZ;
          pad.fGridx = ps.gridX ? 1 : 0;
          pad.fGridy = ps.gridY ? 1 : 0;
          pad.fTickx = ps.tickX;
          pad.fTicky = ps.tickY;
          await padPainter.redrawPadSnap();
          if (token !== this.renderToken) return;
        }
      }

      if (ps.statsNdc && tab.options.showStats) {
        const statsPainter =
          padPainter.findPainterFor(null, 'stats', clTPaveStats) ??
          padPainter.findPainterFor(null, '', clTPaveStats);
        const statsObj = statsPainter?.getObject();
        if (statsObj && statsPainter) {
          statsObj.fX1NDC = ps.statsNdc.x1;
          statsObj.fY1NDC = ps.statsNdc.y1;
          statsObj.fX2NDC = ps.statsNdc.x2;
          statsObj.fY2NDC = ps.statsNdc.y2;
          await statsPainter.redraw();
          if (token !== this.renderToken) return;
        }
      }

      if (ps.zoomX || ps.zoomY || ps.zoomZ) {
        const fp = padPainter.getFramePainter();
        if (fp) {
          await fp.zoom(
            ps.zoomX ? ps.zoomX[0] : undefined,
            ps.zoomX ? ps.zoomX[1] : undefined,
            ps.zoomY ? ps.zoomY[0] : undefined,
            ps.zoomY ? ps.zoomY[1] : undefined,
            ps.zoomZ ? ps.zoomZ[0] : undefined,
            ps.zoomZ ? ps.zoomZ[1] : undefined,
            true
          );
        }
      }
    }
  }

  private buildDrawOpt(item: OverlayItem, isSame: boolean): string {
    let opt = (item.drawOpt || '').trim();

    if (item.kind === 'graph') {
      if (isSame) {
        // For TGraph overlays in ROOT/JSROOT: omit 'A' (axis) and do NOT append trailing 'same'
        opt = opt.replace(/\bsame\b/gi, '').replace(/a/gi, '').trim();
        return opt || 'LP';
      }
      // First graph on pad needs 'A' to draw frame axes
      if (!opt) return defaultDrawOptFor('graph', item.rawObj);
      if (!/a/i.test(opt)) {
        opt = `A${opt}`;
      }
      return opt;
    }

    if (isSame && !/\bsame\b/i.test(opt)) {
      opt = opt ? `${opt} same` : 'same';
    }
    return opt;
  }

  private buildExportBundle(): { items: ExportableHistogram[]; ctx: ExportContext } | null {
    this.snapshotPadState();
    const tab = this.getActiveTab();
    const visibleItems = tab.items.filter(
      (i) => i.visible && (i.kind === '1d' || i.kind === '2d' || i.kind === 'graph')
    );
    if (visibleItems.length === 0) {
      return null;
    }
    const multiOverlay = visibleItems.length > 1;
    const items: ExportableHistogram[] = visibleItems.map((item) => {
      const preparedObj = prepareDrawableClone(item, tab.options, tab.rebin, multiOverlay);
      return {
        label: item.label,
        fileName: item.fileName,
        rootPath: item.rootPath,
        kind: item.kind === '2d' ? '2d' : item.kind === 'graph' ? 'graph' : '1d',
        drawOpt: item.drawOpt,
        colorCss: rootColorToCss(preparedObj.fLineColor ?? item.color),
        obj: preparedObj,
      };
    });
    const ps = tab.padState;
    const ctx: ExportContext = {
      rebinX: tab.rebin.rebinX,
      rebinY: tab.rebin.rebinY,
      normalized: tab.options.normalizeArea,
      targetArea: tab.options.targetArea,
      useBinWidth: tab.options.normalizeUseWidth,
      logX: ps.logX > 0,
      logY: ps.logY > 0,
      logZ: ps.logZ > 0,
      grid: ps.gridX || ps.gridY,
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
