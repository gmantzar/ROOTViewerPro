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

export type DrawableKind = '1d' | '2d' | 'graph' | 'canvas' | 'other';

export interface OverlayItem {
  id: string;
  label: string;
  sourceInfo: string;
  rawObj: any;
  kind: DrawableKind;
  drawOpt: string;
  color: number;
  lineWidth: number;
  markerStyle: number;
  visible: boolean;
  /** Computed integral of the original histogram (for display in the overlay bar) */
  rawIntegral?: number;
}

export interface PlotDisplayOptions {
  normalizeArea: boolean;
  targetArea: number;
  normalizeUseWidth: boolean;
  logX: boolean;
  logY: boolean;
  logZ: boolean;
  grid: boolean;
  showLegend: boolean;
  showStats: boolean;
}

/** High-contrast ROOT color indices paired with matching CSS swatches */
export const ROOT_COLOR_PALETTE: Array<{ root: number; css: string; name: string }> = [
  { root: 600, css: '#2563eb', name: 'Blue' },       // kBlue
  { root: 632, css: '#dc2626', name: 'Red' },        // kRed
  { root: 418, css: '#16a34a', name: 'Green+2' },    // kGreen+2
  { root: 800, css: '#ea580c', name: 'Orange' },     // kOrange
  { root: 880, css: '#9333ea', name: 'Violet' },     // kViolet
  { root: 433, css: '#0891b2', name: 'Cyan+1' },     // kCyan+1
  { root: 617, css: '#db2777', name: 'Magenta+1' },  // kMagenta+1
  { root: 1,   css: '#111827', name: 'Black' },      // kBlack
  { root: 840, css: '#0d9488', name: 'Teal' },       // kTeal
  { root: 862, css: '#4f46e5', name: 'Azure+2' },    // kAzure+2
];

const MARKER_STYLES = [20, 21, 22, 23, 24, 25, 26, 28, 33, 34];

export function classifyObject(obj: any): DrawableKind {
  const t: string = obj?._typename ?? '';
  if (t.startsWith('TH1') || t.startsWith('TProfile') && !t.startsWith('TProfile2') && !t.startsWith('TProfile3')) {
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

export function rootColorToCss(rootColor: number): string {
  const found = ROOT_COLOR_PALETTE.find((c) => c.root === rootColor);
  if (found) return found.css;
  return '#3b82f6';
}

function getBinWidth1D(axis: any, bin: number): number {
  const nbins = axis?.fNbins ?? 1;
  if (axis?.fXbins && axis.fXbins.length === nbins + 1) {
    return axis.fXbins[bin] - axis.fXbins[bin - 1];
  }
  return ((axis?.fXmax ?? 1) - (axis?.fXmin ?? 0)) / Math.max(1, nbins);
}

/**
 * Computes the integral of a 1D or 2D ROOT histogram over in-range bins [1..N].
 */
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
 * Deep-clones a ROOT object and optionally normalizes 1D/2D histogram bin contents
 * and fSumw2 errors to `targetArea` (matching ROOT's h->Scale(target / h->Integral(...))).
 */
function prepareDrawableClone(
  item: OverlayItem,
  opts: PlotDisplayOptions,
  applyColorStyle: boolean
): any {
  const obj = clone(item.rawObj);

  if (applyColorStyle && (item.kind === '1d' || item.kind === 'graph')) {
    obj.fLineColor = item.color;
    obj.fMarkerColor = item.color;
    obj.fLineWidth = item.lineWidth;
    obj.fMarkerStyle = item.markerStyle;
    obj.fFillStyle = 0;
  }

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
        // Preserve true statistical uncertainty when scaling (avoid ROOT's sqrt(scaled) pitfall)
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
      // Reset cached min/max so ROOT/JSROOT rescales properly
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

export class OverlayManager {
  private items: OverlayItem[] = [];
  private nextId = 1;
  private renderToken = 0;

  public options: PlotDisplayOptions = {
    normalizeArea: false,
    targetArea: 1,
    normalizeUseWidth: false,
    logX: false,
    logY: false,
    logZ: false,
    grid: false,
    showLegend: true,
    showStats: true,
  };

  constructor(
    private readonly plotContainer: HTMLElement,
    private readonly onStateChange: () => void
  ) {}

  getItems(): readonly OverlayItem[] {
    return this.items;
  }

  hasItems(): boolean {
    return this.items.length > 0;
  }

  private pickNextStyle(): { color: number; markerStyle: number } {
    const used = new Set(this.items.map((i) => i.color));
    let colorObj = ROOT_COLOR_PALETTE.find((c) => !used.has(c.root));
    if (!colorObj) {
      colorObj = ROOT_COLOR_PALETTE[this.items.length % ROOT_COLOR_PALETTE.length];
    }
    const markerStyle = MARKER_STYLES[this.items.length % MARKER_STYLES.length];
    return { color: colorObj.root, markerStyle };
  }

  async drawSingle(rawObj: any, label: string, sourceInfo: string, drawOpt?: string): Promise<void> {
    const kind = classifyObject(rawObj);
    const style = ROOT_COLOR_PALETTE[0];
    const item: OverlayItem = {
      id: `ov_${this.nextId++}`,
      label,
      sourceInfo,
      rawObj,
      kind,
      drawOpt: drawOpt ?? defaultDrawOptFor(kind),
      color: style.root,
      lineWidth: 2,
      markerStyle: MARKER_STYLES[0],
      visible: true,
      rawIntegral:
        kind === '1d' || kind === '2d'
          ? computeHistogramIntegral(rawObj, false)
          : undefined,
    };
    this.items = [item];
    this.onStateChange();
    await this.render();
  }

  async drawSame(rawObj: any, label: string, sourceInfo: string, drawOpt?: string): Promise<void> {
    const kind = classifyObject(rawObj);
    // If nothing drawn yet or incompatible non-overlayable canvas/2D mix, start fresh when needed
    if (this.items.length === 0 || this.items[0].kind === 'canvas' || kind === 'canvas') {
      return this.drawSingle(rawObj, label, sourceInfo, drawOpt);
    }

    const { color, markerStyle } = this.pickNextStyle();
    const item: OverlayItem = {
      id: `ov_${this.nextId++}`,
      label,
      sourceInfo,
      rawObj,
      kind,
      drawOpt: drawOpt ?? defaultDrawOptFor(kind),
      color,
      lineWidth: 2,
      markerStyle,
      visible: true,
      rawIntegral:
        kind === '1d' || kind === '2d'
          ? computeHistogramIntegral(rawObj, false)
          : undefined,
    };
    this.items.push(item);
    this.onStateChange();
    await this.render();
  }

  async removeItem(id: string): Promise<void> {
    this.items = this.items.filter((i) => i.id !== id);
    this.onStateChange();
    await this.render();
  }

  async toggleVisibility(id: string): Promise<void> {
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    item.visible = !item.visible;
    this.onStateChange();
    await this.render();
  }

  async updateItemDrawOpt(id: string, drawOpt: string): Promise<void> {
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    item.drawOpt = drawOpt;
    this.onStateChange();
    await this.render();
  }

  async cycleItemColor(id: string): Promise<void> {
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    const idx = ROOT_COLOR_PALETTE.findIndex((c) => c.root === item.color);
    const next = ROOT_COLOR_PALETTE[(idx + 1) % ROOT_COLOR_PALETTE.length];
    item.color = next.root;
    this.onStateChange();
    await this.render();
  }

  async clear(): Promise<void> {
    this.items = [];
    cleanup(this.plotContainer);
    this.plotContainer.innerHTML = '';
    this.onStateChange();
  }

  async updateOptions(partial: Partial<PlotDisplayOptions>): Promise<void> {
    Object.assign(this.options, partial);
    this.onStateChange();
    if (this.items.length > 0) {
      await this.render();
    }
  }

  handleResize(): void {
    if (this.items.length > 0) {
      resize(this.plotContainer);
    }
  }

  async render(): Promise<void> {
    const token = ++this.renderToken;
    cleanup(this.plotContainer);
    this.plotContainer.innerHTML = '';

    const visibleItems = this.items.filter((i) => i.visible);
    if (visibleItems.length === 0) {
      return;
    }

    // Configure global stats box visibility before drawing
    gStyle.fOptStat = this.options.showStats ? 1111 : 0;

    const multiOverlay = visibleItems.length > 1;
    const prepared = visibleItems.map((item) =>
      prepareDrawableClone(item, this.options, multiOverlay || item.kind === '1d')
    );

    // For multiple 1D histograms, compute global Y range so nothing is ever clipped
    const all1D = visibleItems.every((i) => i.kind === '1d');
    if (multiOverlay && all1D) {
      let gMin = Infinity;
      let gMax = -Infinity;
      for (const h of prepared) {
        const { min, max } = get1DMinMax(h, this.options.logY);
        if (min < gMin) gMin = min;
        if (max > gMax) gMax = max;
      }
      if (Number.isFinite(gMin) && Number.isFinite(gMax) && gMax > gMin) {
        if (this.options.logY) {
          prepared[0].fMinimum = Math.max(gMin * 0.5, 1e-12);
          prepared[0].fMaximum = gMax * 2.5;
        } else {
          const span = gMax - gMin;
          prepared[0].fMinimum = gMin >= 0 ? 0 : gMin - span * 0.08;
          prepared[0].fMaximum = gMax + span * 0.14;
        }
      }
    }

    // Draw first object
    const firstOpt = this.buildDrawOpt(visibleItems[0], false);
    await draw(this.plotContainer, prepared[0], firstOpt);
    if (token !== this.renderToken) return;

    // Superimpose remaining objects with "same"
    for (let i = 1; i < visibleItems.length; i++) {
      const sameOpt = this.buildDrawOpt(visibleItems[i], true);
      await draw(this.plotContainer, prepared[i], sameOpt);
      if (token !== this.renderToken) return;
    }

    // Draw ROOT TLegend on canvas when overlaying >= 2 items and legend is enabled
    if (multiOverlay && this.options.showLegend) {
      const leg = create(clTLegend);
      const rows = visibleItems.length;
      const height = Math.min(0.45, Math.max(0.1, rows * 0.055 + 0.03));
      leg.fX1NDC = 0.56;
      leg.fX2NDC = 0.89;
      leg.fY2NDC = 0.88;
      leg.fY1NDC = Math.max(0.42, 0.88 - height);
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

    // Apply pad log-scale & grid settings
    const padPainter = getElementPadPainter(this.plotContainer);
    if (padPainter) {
      const pad = padPainter.getRootPad();
      if (pad) {
        pad.fLogx = this.options.logX ? 1 : 0;
        pad.fLogy = this.options.logY ? 1 : 0;
        pad.fLogz = this.options.logZ ? 1 : 0;
        pad.fGridx = this.options.grid ? 1 : 0;
        pad.fGridy = this.options.grid ? 1 : 0;
        await padPainter.redrawPadSnap();
      }
    }
  }

  private buildDrawOpt(item: OverlayItem, isSame: boolean): string {
    let opt = (item.drawOpt || '').trim();
    if (!this.options.showStats && item.kind === '1d') {
      // JSROOT honors optStat globally, no extra token needed
    }
    if (isSame) {
      if (!/\bsame\b/i.test(opt)) {
        opt = opt ? `${opt} same` : 'same';
      }
    }
    return opt;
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

  async exportPngBase64(): Promise<string | null> {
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
      const dataUrl = canvas.toDataURL('image/png');
      return dataUrl.replace(/^data:image\/png;base64,/, '');
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}
