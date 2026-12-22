import { binToLowEdge, binToUpEdge, THnSparseAxisInfo } from './thnSparse';

export interface ExportableHistogram {
  label: string;
  fileName: string;
  rootPath: string;
  kind: '1d' | '2d' | 'graph';
  drawOpt: string;
  colorCss: string;
  /** Prepared (already rebinned & normalized if enabled) JSROOT histogram or TGraph */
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

function extractGraphArrays(obj: any): {
  x: number[];
  y: number[];
  exLow: number[];
  exHigh: number[];
  eyLow: number[];
  eyHigh: number[];
  hasErrors: boolean;
} {
  const n: number = obj?.fNpoints ?? obj?.fX?.length ?? 0;
  const x: number[] = new Array(n);
  const y: number[] = new Array(n);
  const exLow: number[] = new Array(n);
  const exHigh: number[] = new Array(n);
  const eyLow: number[] = new Array(n);
  const eyHigh: number[] = new Array(n);

  const fx = obj?.fX ?? [];
  const fy = obj?.fY ?? [];
  const fEX = obj?.fEX;
  const fEY = obj?.fEY;
  const fEXlow = obj?.fEXlow ?? obj?.fExL;
  const fEXhigh = obj?.fEXhigh ?? obj?.fExH;
  const fEYlow = obj?.fEYlow ?? (Array.isArray(obj?.fEyL) ? obj.fEyL[0]?.fArray ?? obj.fEyL[0] : undefined);
  const fEYhigh = obj?.fEYhigh ?? (Array.isArray(obj?.fEyH) ? obj.fEyH[0]?.fArray ?? obj.fEyH[0] : undefined);

  let hasErrors = false;
  for (let i = 0; i < n; i++) {
    x[i] = fx[i] ?? 0;
    y[i] = fy[i] ?? 0;
    exLow[i] = fEXlow ? (fEXlow[i] ?? 0) : fEX ? (fEX[i] ?? 0) : 0;
    exHigh[i] = fEXhigh ? (fEXhigh[i] ?? 0) : fEX ? (fEX[i] ?? 0) : 0;
    eyLow[i] = fEYlow ? (fEYlow[i] ?? 0) : fEY ? (fEY[i] ?? 0) : 0;
    eyHigh[i] = fEYhigh ? (fEYhigh[i] ?? 0) : fEY ? (fEY[i] ?? 0) : 0;
    if (exLow[i] > 0 || exHigh[i] > 0 || eyLow[i] > 0 || eyHigh[i] > 0) {
      hasErrors = true;
    }
  }
  return { x, y, exLow, exHigh, eyLow, eyHigh, hasErrors };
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
 * Exports 1D (single or overlaid), 2D histograms, or TGraphs to clean CSV.
 */
export function generateCsv(items: ExportableHistogram[], ctx: ExportContext): string {
  if (items.length === 0) {
    return '';
  }

  const lines: string[] = [];
  lines.push('# Exported by ROOT Viewer Pro');
  for (const item of items) {
    lines.push(`# Object: ${item.label} | File: ${item.fileName} | Path: ${item.rootPath}`);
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

  // All TGraphs
  if (items.every((i) => i.kind === 'graph')) {
    if (items.length === 1) {
      const g = extractGraphArrays(items[0].obj);
      lines.push('point,x,y,ex_low,ex_high,ey_low,ey_high');
      for (let i = 0; i < g.x.length; i++) {
        lines.push(`${i},${g.x[i]},${g.y[i]},${g.exLow[i]},${g.exHigh[i]},${g.eyLow[i]},${g.eyHigh[i]}`);
      }
    } else {
      lines.push('graph,point,x,y,ex_low,ex_high,ey_low,ey_high');
      for (const item of items) {
        const g = extractGraphArrays(item.obj);
        for (let i = 0; i < g.x.length; i++) {
          lines.push(
            `${csvEscape(item.label)},${i},${g.x[i]},${g.y[i]},${g.exLow[i]},${g.exHigh[i]},${g.eyLow[i]},${g.eyHigh[i]}`
          );
        }
      }
    }
    return lines.join('\n') + '\n';
  }

  // 1D histograms (or mixed 1D + TGraph)
  const hasMixedGraph = items.some((i) => i.kind === 'graph');
  if (hasMixedGraph) {
    lines.push('series,index,x,y,ex_low,ex_high,ey_low,ey_high');
    for (const item of items) {
      if (item.kind === 'graph') {
        const g = extractGraphArrays(item.obj);
        for (let i = 0; i < g.x.length; i++) {
          lines.push(
            `${csvEscape(item.label)},${i},${g.x[i]},${g.y[i]},${g.exLow[i]},${g.exHigh[i]},${g.eyLow[i]},${g.eyHigh[i]}`
          );
        }
      } else {
        const axX = axisToInfo(item.obj.fXaxis, 0);
        for (let bx = 1; bx <= axX.nbins; bx++) {
          const xLo = binToLowEdge(axX, bx);
          const xHi = binToUpEdge(axX, bx);
          const xMid = 0.5 * (xLo + xHi);
          const halfW = 0.5 * (xHi - xLo);
          const val = item.obj.fArray?.[bx] ?? 0;
          const err = getBinError(item.obj, bx);
          lines.push(`${csvEscape(item.label)},${bx},${xMid},${val},${halfW},${halfW},${err},${err}`);
        }
      }
    }
    return lines.join('\n') + '\n';
  }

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

  // 1D histograms & TGraphs (supports single, multiple, or mixed overlays)
  const plotItems = items.filter((i) => i.kind === '1d' || i.kind === 'graph');
  lines.push('');
  lines.push('fig, ax = plt.subplots(figsize=(8, 5.5), dpi=150)');
  lines.push('');

  for (let idx = 0; idx < plotItems.length; idx++) {
    const item = plotItems[idx];
    if (item.kind === 'graph') {
      const g = extractGraphArrays(item.obj);
      const optLower = item.drawOpt.toLowerCase();
      const fmt = optLower.includes('l') ? '-o' : 'o';

      lines.push(`# --- Graph ${idx + 1}: ${item.label} ---`);
      lines.push(`x_${idx} = ${formatPyArray(g.x)}`);
      lines.push(`y_${idx} = ${formatPyArray(g.y)}`);
      if (g.hasErrors) {
        lines.push(`xerr_${idx} = np.vstack([${formatPyArray(g.exLow)}, ${formatPyArray(g.exHigh)}])`);
        lines.push(`yerr_${idx} = np.vstack([${formatPyArray(g.eyLow)}, ${formatPyArray(g.eyHigh)}])`);
        lines.push(
          `ax.errorbar(x_${idx}, y_${idx}, xerr=xerr_${idx}, yerr=yerr_${idx}, fmt=${pyStr(fmt)}, markersize=4.5, capsize=2, color=${pyStr(item.colorCss)}, label=${pyStr(item.label)})`
        );
      } else {
        lines.push(
          `ax.plot(x_${idx}, y_${idx}, ${pyStr(fmt)}, markersize=4.5, linewidth=1.6, color=${pyStr(item.colorCss)}, label=${pyStr(item.label)})`
        );
      }
      lines.push('');
    } else {
      const axX = axisToInfo(item.obj.fXaxis, 0);
      const xEdges = getEdges(axX);
      const yVals: number[] = new Array(axX.nbins);
      const yErrs: number[] = new Array(axX.nbins);
      for (let bx = 1; bx <= axX.nbins; bx++) {
        yVals[bx - 1] = item.obj.fArray?.[bx] ?? 0;
        yErrs[bx - 1] = getBinError(item.obj, bx);
      }

      const optLower = item.drawOpt.toLowerCase();
      const drawAsPoints = optLower.includes('e') || optLower.includes('p');

      lines.push(`# --- Histogram ${idx + 1}: ${item.label} ---`);
      lines.push(`x_edges_${idx} = ${formatPyArray(xEdges)}`);
      lines.push(`y_${idx} = ${formatPyArray(yVals)}`);
      lines.push(`yerr_${idx} = ${formatPyArray(yErrs)}`);
      if (drawAsPoints) {
        lines.push(`x_centers_${idx} = 0.5 * (x_edges_${idx}[:-1] + x_edges_${idx}[1:])`);
        lines.push(
          `ax.errorbar(x_centers_${idx}, y_${idx}, yerr=yerr_${idx}, fmt="o", markersize=3.5, capsize=1.5, color=${pyStr(item.colorCss)}, label=${pyStr(item.label)})`
        );
      } else {
        lines.push(
          `ax.stairs(y_${idx}, x_edges_${idx}, color=${pyStr(item.colorCss)}, linewidth=1.6, label=${pyStr(item.label)})`
        );
      }
      lines.push('');
    }
  }

  // Axis titles from first item (supporting both TH1 and TGraph.fHistogram / semicolon-delimited fTitle)
  const firstObj = plotItems[0].obj;
  let xTitle = firstObj.fXaxis?.fTitle || firstObj.fHistogram?.fXaxis?.fTitle || '';
  let yTitle = firstObj.fYaxis?.fTitle || firstObj.fHistogram?.fYaxis?.fTitle || '';
  let plotTitle = plotItems.length === 1 ? (firstObj.fTitle || plotItems[0].label) : '';
  if (typeof firstObj.fTitle === 'string' && firstObj.fTitle.includes(';')) {
    const parts = firstObj.fTitle.split(';');
    if (plotItems.length === 1) plotTitle = parts[0] || plotTitle;
    if (!xTitle && parts[1]) xTitle = parts[1];
    if (!yTitle && parts[2]) yTitle = parts[2];
  }

  if (plotTitle) {
    lines.push(`ax.set_title(${pyStr(rootTitleToMpl(plotTitle))})`);
  }
  lines.push(`ax.set_xlabel(${pyStr(rootTitleToMpl(xTitle || 'X'))})`);
  lines.push(`ax.set_ylabel(${pyStr(rootTitleToMpl(yTitle || 'Y'))})`);
  if (ctx.logX) lines.push('ax.set_xscale("log")');
  if (ctx.logY) lines.push('ax.set_yscale("log")');
  if (ctx.grid) lines.push('ax.grid(True, alpha=0.35)');
  if (ctx.showLegend) lines.push('ax.legend(frameon=True)');
  lines.push('fig.tight_layout()');
  lines.push('fig.savefig("root_plot.png", dpi=150)');
  lines.push('plt.show()');

  return lines.join('\n') + '\n';
}
