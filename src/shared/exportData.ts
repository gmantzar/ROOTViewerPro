import { binToLowEdge, binToUpEdge, THnSparseAxisInfo } from './thnSparse';

export interface ExportableHistogram {
  label: string;
  fileName: string;
  rootPath: string;
  kind: '1d' | '2d';
  drawOpt: string;
  colorCss: string;
  /** Prepared (already rebinned & normalized if enabled) JSROOT histogram */
  obj: any;
}

export interface ExportContext {
  rebinX: number;
  rebinY: number;
  normalized: boolean;
  targetArea: number;
  useBinWidth: boolean;
  logX: boolean;
  logY: boolean;
  logZ: boolean;
  grid: boolean;
  showLegend: boolean;
}

function axisToInfo(axis: any, index: number): THnSparseAxisInfo {
  const nbins: number = axis?.fNbins ?? 1;
  const rawXbins = axis?.fXbins;
  const xbins =
    rawXbins && rawXbins.length === nbins + 1
      ? Float64Array.from(rawXbins)
      : null;
  return {
    index,
    name: axis?.fName || `axis${index}`,
    title: (axis?.fTitle || '').trim(),
    nbins,
    xmin: axis?.fXmin ?? 0,
    xmax: axis?.fXmax ?? 1,
    xbins,
  };
}

function getEdges(axisInfo: THnSparseAxisInfo): number[] {
  const edges: number[] = new Array(axisInfo.nbins + 1);
  for (let b = 1; b <= axisInfo.nbins; b++) {
    edges[b - 1] = binToLowEdge(axisInfo, b);
  }
  edges[axisInfo.nbins] = binToUpEdge(axisInfo, axisInfo.nbins);
  return edges;
}

function getBinError(obj: any, flatIdx: number): number {
  const sw2 = obj?.fSumw2;
  if (sw2 && sw2.length > flatIdx) {
    return Math.sqrt(Math.max(0, sw2[flatIdx] ?? 0));
  }
  return Math.sqrt(Math.max(0, obj?.fArray?.[flatIdx] ?? 0));
}

function csvEscape(val: string): string {
  if (/[",\n\r]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

function arraysClose(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i] - b[i]) > 1e-9 * Math.max(1, Math.abs(a[i]), Math.abs(b[i]))) {
      return false;
    }
  }
  return true;
}

/**
 * Exports 1D (single or overlaid) or 2D histograms to clean CSV.
 */
export function generateCsv(items: ExportableHistogram[], ctx: ExportContext): string {
  if (items.length === 0) {
    return '';
  }

  const lines: string[] = [];
  lines.push('# Exported by ROOT Viewer Pro');
  for (const item of items) {
    lines.push(`# Histogram: ${item.label} | File: ${item.fileName} | Path: ${item.rootPath}`);
  }
  if (ctx.rebinX > 1 || ctx.rebinY > 1) {
    lines.push(`# Rebin: X=${ctx.rebinX}${items[0].kind === '2d' ? `, Y=${ctx.rebinY}` : ''}`);
  }
  if (ctx.normalized) {
    lines.push(`# Normalized to area=${ctx.targetArea}${ctx.useBinWidth ? ' (Integral("width"))' : ''}`);
  }

  const first = items[0];
  if (first.kind === '2d') {
    const axX = axisToInfo(first.obj.fXaxis, 0);
    const axY = axisToInfo(first.obj.fYaxis, 1);
    const stride = axX.nbins + 2;
    lines.push('bin_x,bin_y,x_low,x_center,x_high,y_low,y_center,y_high,content,error');
    for (let by = 1; by <= axY.nbins; by++) {
      const yLo = binToLowEdge(axY, by);
      const yHi = binToUpEdge(axY, by);
      const yMid = 0.5 * (yLo + yHi);
      const rowOff = by * stride;
      for (let bx = 1; bx <= axX.nbins; bx++) {
        const xLo = binToLowEdge(axX, bx);
        const xHi = binToUpEdge(axX, bx);
        const xMid = 0.5 * (xLo + xHi);
        const idx = rowOff + bx;
        const val = first.obj.fArray?.[idx] ?? 0;
        const err = getBinError(first.obj, idx);
        lines.push(`${bx},${by},${xLo},${xMid},${xHi},${yLo},${yMid},${yHi},${val},${err}`);
      }
    }
    return lines.join('\n') + '\n';
  }

  // 1D histograms
  const hists1d = items.filter((i) => i.kind === '1d');
  if (hists1d.length === 1) {
    const h = hists1d[0];
    const axX = axisToInfo(h.obj.fXaxis, 0);
    lines.push('bin,x_low,x_center,x_high,content,error');
    for (let bx = 1; bx <= axX.nbins; bx++) {
      const xLo = binToLowEdge(axX, bx);
      const xHi = binToUpEdge(axX, bx);
      const xMid = 0.5 * (xLo + xHi);
      const val = h.obj.fArray?.[bx] ?? 0;
      const err = getBinError(h.obj, bx);
      lines.push(`${bx},${xLo},${xMid},${xHi},${val},${err}`);
    }
    return lines.join('\n') + '\n';
  }

  // Multiple 1D histograms: side-by-side if common binning, otherwise tidy long format
  const axes = hists1d.map((h) => axisToInfo(h.obj.fXaxis, 0));
  const edgeLists = axes.map((a) => getEdges(a));
  const sameBinning = edgeLists.every((e) => arraysClose(e, edgeLists[0]));

  if (sameBinning) {
    const headerCols = ['bin', 'x_low', 'x_center', 'x_high'];
    for (const h of hists1d) {
      headerCols.push(csvEscape(`${h.label}_content`), csvEscape(`${h.label}_error`));
    }
    lines.push(headerCols.join(','));
    const axX = axes[0];
    for (let bx = 1; bx <= axX.nbins; bx++) {
      const xLo = binToLowEdge(axX, bx);
      const xHi = binToUpEdge(axX, bx);
      const xMid = 0.5 * (xLo + xHi);
      const row: Array<string | number> = [bx, xLo, xMid, xHi];
      for (const h of hists1d) {
        row.push(h.obj.fArray?.[bx] ?? 0, getBinError(h.obj, bx));
      }
      lines.push(row.join(','));
    }
  } else {
    lines.push('histogram,bin,x_low,x_center,x_high,content,error');
    for (let idxH = 0; idxH < hists1d.length; idxH++) {
      const h = hists1d[idxH];
      const axX = axes[idxH];
      for (let bx = 1; bx <= axX.nbins; bx++) {
        const xLo = binToLowEdge(axX, bx);
        const xHi = binToUpEdge(axX, bx);
        const xMid = 0.5 * (xLo + xHi);
        const val = h.obj.fArray?.[bx] ?? 0;
        const err = getBinError(h.obj, bx);
        lines.push(`${csvEscape(h.label)},${bx},${xLo},${xMid},${xHi},${val},${err}`);
      }
    }
  }

  return lines.join('\n') + '\n';
}

function pyStr(s: string): string {
  return JSON.stringify(s);
}

/**
 * Light conversion of common ROOT TLatex tokens into Matplotlib-friendly strings
 * while keeping the result valid even without full LaTeX installed.
 */
function rootTitleToMpl(s: string): string {
  if (!s) return '';
  return s
    .replace(/#it\{([^}]+)\}/g, '$1')
    .replace(/#bf\{([^}]+)\}/g, '$1')
    .replace(/#times/g, '×')
    .replace(/#pm/g, '±')
    .replace(/#rightarrow/g, '→')
    .trim();
}

function formatPyArray(arr: number[], perLine = 10): string {
  const parts: string[] = [];
  for (let i = 0; i < arr.length; i += perLine) {
    const slice = arr.slice(i, i + perLine).map((v) => (Number.isFinite(v) ? String(v) : '0'));
    parts.push('    ' + slice.join(', '));
  }
  return 'np.array([\n' + parts.join(',\n') + '\n])';
}

/**
 * Generates a standalone, runnable Python/Matplotlib script reproducing the active plot.
 */
export function generateMatplotlibPython(
  items: ExportableHistogram[],
  ctx: ExportContext
): string {
  if (items.length === 0) {
    return '';
  }

  const lines: string[] = [];
  lines.push('#!/usr/bin/env python3');
  lines.push('"""');
  lines.push('Generated by ROOT Viewer Pro (VS Code Extension)');
  for (const item of items) {
    lines.push(`- ${item.label}: ${item.fileName} :: ${item.rootPath}`);
  }
  if (ctx.rebinX > 1 || ctx.rebinY > 1) {
    lines.push(`- Rebin: X=${ctx.rebinX}${items[0].kind === '2d' ? `, Y=${ctx.rebinY}` : ''}`);
  }
  if (ctx.normalized) {
    lines.push(`- Normalized to area=${ctx.targetArea}${ctx.useBinWidth ? ' (Integral("width"))' : ''}`);
  }
  lines.push('"""');
  lines.push('');
  lines.push('import numpy as np');
  lines.push('import matplotlib.pyplot as plt');

  const first = items[0];
  if (first.kind === '2d') {
    if (ctx.logZ) {
      lines.push('from matplotlib.colors import LogNorm');
    }
    lines.push('');

    const axX = axisToInfo(first.obj.fXaxis, 0);
    const axY = axisToInfo(first.obj.fYaxis, 1);
    const xEdges = getEdges(axX);
    const yEdges = getEdges(axY);
    const stride = axX.nbins + 2;

    const zFlat: number[] = new Array(axY.nbins * axX.nbins);
    let k = 0;
    for (let by = 1; by <= axY.nbins; by++) {
      const rowOff = by * stride;
      for (let bx = 1; bx <= axX.nbins; bx++) {
        zFlat[k++] = first.obj.fArray?.[rowOff + bx] ?? 0;
      }
    }

    lines.push(`x_edges = ${formatPyArray(xEdges)}`);
    lines.push(`y_edges = ${formatPyArray(yEdges)}`);
    lines.push(`z_values = ${formatPyArray(zFlat)}.reshape((${axY.nbins}, ${axX.nbins}))`);
    lines.push('');
    lines.push('fig, ax = plt.subplots(figsize=(8, 6), dpi=150)');
    if (ctx.logZ) {
      lines.push('z_plot = np.ma.masked_less_equal(z_values, 0)');
      lines.push('mesh = ax.pcolormesh(x_edges, y_edges, z_plot, norm=LogNorm(), cmap="viridis")');
    } else {
      lines.push('mesh = ax.pcolormesh(x_edges, y_edges, z_values, cmap="viridis")');
    }
    lines.push('cbar = fig.colorbar(mesh, ax=ax)');
    lines.push('cbar.set_label("Counts")');
    lines.push(`ax.set_title(${pyStr(rootTitleToMpl(first.obj.fTitle || first.label))})`);
    lines.push(`ax.set_xlabel(${pyStr(rootTitleToMpl(axX.title || axX.name))})`);
    lines.push(`ax.set_ylabel(${pyStr(rootTitleToMpl(axY.title || axY.name))})`);
    if (ctx.logX) lines.push('ax.set_xscale("log")');
    if (ctx.logY) lines.push('ax.set_yscale("log")');
    if (ctx.grid) lines.push('ax.grid(True, alpha=0.35)');
    lines.push('fig.tight_layout()');
    lines.push('fig.savefig("root_plot.png", dpi=150)');
    lines.push('plt.show()');
    return lines.join('\n') + '\n';
  }

  // 1D histograms
  const hists1d = items.filter((i) => i.kind === '1d');
  lines.push('');
  lines.push('fig, ax = plt.subplots(figsize=(8, 5.5), dpi=150)');
  lines.push('');

  for (let idx = 0; idx < hists1d.length; idx++) {
    const h = hists1d[idx];
    const axX = axisToInfo(h.obj.fXaxis, 0);
    const xEdges = getEdges(axX);
    const yVals: number[] = new Array(axX.nbins);
    const yErrs: number[] = new Array(axX.nbins);
    for (let bx = 1; bx <= axX.nbins; bx++) {
      yVals[bx - 1] = h.obj.fArray?.[bx] ?? 0;
      yErrs[bx - 1] = getBinError(h.obj, bx);
    }

    const optLower = h.drawOpt.toLowerCase();
    const drawAsPoints = optLower.includes('e') || optLower.includes('p');

    lines.push(`# --- Histogram ${idx + 1}: ${h.label} ---`);
    lines.push(`x_edges_${idx} = ${formatPyArray(xEdges)}`);
    lines.push(`y_${idx} = ${formatPyArray(yVals)}`);
    lines.push(`yerr_${idx} = ${formatPyArray(yErrs)}`);
    if (drawAsPoints) {
      lines.push(`x_centers_${idx} = 0.5 * (x_edges_${idx}[:-1] + x_edges_${idx}[1:])`);
      lines.push(
        `ax.errorbar(x_centers_${idx}, y_${idx}, yerr=yerr_${idx}, fmt="o", markersize=3.5, capsize=1.5, color=${pyStr(h.colorCss)}, label=${pyStr(h.label)})`
      );
    } else {
      lines.push(
        `ax.stairs(y_${idx}, x_edges_${idx}, color=${pyStr(h.colorCss)}, linewidth=1.6, label=${pyStr(h.label)})`
      );
    }
    lines.push('');
  }

  const primaryAxX = axisToInfo(hists1d[0].obj.fXaxis, 0);
  const primaryYTitle = (hists1d[0].obj.fYaxis?.fTitle || 'Counts').trim();
  const plotTitle = hists1d.length === 1 ? (hists1d[0].obj.fTitle || hists1d[0].label) : '';

  if (plotTitle) {
    lines.push(`ax.set_title(${pyStr(rootTitleToMpl(plotTitle))})`);
  }
  lines.push(`ax.set_xlabel(${pyStr(rootTitleToMpl(primaryAxX.title || primaryAxX.name))})`);
  lines.push(`ax.set_ylabel(${pyStr(rootTitleToMpl(primaryYTitle))})`);
  if (ctx.logX) lines.push('ax.set_xscale("log")');
  if (ctx.logY) lines.push('ax.set_yscale("log")');
  if (ctx.grid) lines.push('ax.grid(True, alpha=0.35)');
  if (ctx.showLegend) lines.push('ax.legend(frameon=True)');
  lines.push('fig.tight_layout()');
  lines.push('fig.savefig("root_plot.png", dpi=150)');
  lines.push('plt.show()');

  return lines.join('\n') + '\n';
}
