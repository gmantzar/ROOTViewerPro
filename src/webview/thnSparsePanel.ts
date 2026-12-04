import { createHistogram } from 'jsroot';
import {
  AxisRangeCut,
  UnpackedTHnSparse,
  binToLowEdge,
  binToUpEdge,
  project1D,
  project2D,
  valueToBin,
} from '../shared/thnSparse';

export interface SparseProjectCallback {
  onProject: (
    hist: any,
    meta: {
      label: string;
      fileName: string;
      rootPath: string;
      sparseKey: string;
    },
    asSame: boolean,
    isInitialOpen: boolean
  ) => Promise<void>;
}

interface AxisCutState {
  enabled: boolean;
  minBin: number;
  maxBin: number;
}

export class THnSparsePanel {
  private sparse: UnpackedTHnSparse | null = null;
  private fileName = '';
  private rootPath = '';
  private sparseKey = '';
  private mode: '1d' | '2d' = '1d';
  private axisX = 0;
  private axisY = 1;
  private liveUpdate = true;
  private collapsed = false;
  private cuts: AxisCutState[] = [];

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: SparseProjectCallback
  ) {}

  hide(): void {
    this.sparse = null;
    this.container.classList.add('hidden');
    this.container.innerHTML = '';
  }

  isOpen(): boolean {
    return this.sparse !== null;
  }

  async open(
    sparse: UnpackedTHnSparse,
    fileName: string,
    rootPath: string,
    sparseKey: string
  ): Promise<void> {
    this.sparse = sparse;
    this.fileName = fileName;
    this.rootPath = rootPath;
    this.sparseKey = sparseKey;
    this.mode = '1d';
    this.axisX = 0;
    this.axisY = sparse.ndim > 1 ? 1 : 0;
    this.collapsed = false;
    this.cuts = sparse.axes.map((ax) => ({
      enabled: false,
      minBin: 1,
      maxBin: ax.nbins,
    }));

    this.container.classList.remove('hidden');
    this.renderUi();
    // Immediately project Axis 0 so the user sees a plot right away!
    await this.runProjection(false, true);
  }

  private getActiveCuts(): Record<number, AxisRangeCut | undefined> {
    const out: Record<number, AxisRangeCut | undefined> = {};
    for (let d = 0; d < this.cuts.length; d++) {
      if (this.cuts[d].enabled) {
        out[d] = {
          minBin: Math.min(this.cuts[d].minBin, this.cuts[d].maxBin),
          maxBin: Math.max(this.cuts[d].minBin, this.cuts[d].maxBin),
        };
      }
    }
    return out;
  }

  private buildProjectionLabel(): string {
    if (!this.sparse) return 'Projection';
    const shortName = this.sparse.name.split('/').pop() || this.sparse.name;
    const axX = this.sparse.axes[this.axisX];
    const cutParts: string[] = [];
    for (let d = 0; d < this.cuts.length; d++) {
      if (!this.cuts[d].enabled) continue;
      const ax = this.sparse.axes[d];
      const lo = binToLowEdge(ax, Math.min(this.cuts[d].minBin, this.cuts[d].maxBin));
      const hi = binToUpEdge(ax, Math.max(this.cuts[d].minBin, this.cuts[d].maxBin));
      const axShort = (ax.title || ax.name).split('(')[0].trim();
      cutParts.push(`${axShort}∈[${formatNum(lo)},${formatNum(hi)}]`);
    }
    const projTag =
      this.mode === '1d'
        ? `proj(${axX.title.split('(')[0].trim() || axX.name})`
        : `proj(${this.sparse.axes[this.axisY].title.split('(')[0].trim() || `ax${this.axisY}`} vs ${axX.title.split('(')[0].trim() || `ax${this.axisX}`})`;
    return cutParts.length > 0
      ? `${shortName} ${projTag} | ${cutParts.join(', ')}`
      : `${shortName} ${projTag}`;
  }

  private async runProjection(asSame: boolean, isInitialOpen = false): Promise<void> {
    if (!this.sparse) return;
    const activeCuts = this.getActiveCuts();
    const t0 = performance.now();
    const hist =
      this.mode === '1d'
        ? project1D(this.sparse, this.axisX, createHistogram, { cuts: activeCuts })
        : project2D(this.sparse, this.axisX, this.axisY, createHistogram, { cuts: activeCuts });
    const dt = performance.now() - t0;

    const perfEl = this.container.querySelector('.sparse-perf');
    if (perfEl) {
      perfEl.textContent = `Projected in ${dt.toFixed(1)} ms`;
    }

    const label = this.buildProjectionLabel();
    await this.callbacks.onProject(
      hist,
      {
        label,
        fileName: this.fileName,
        rootPath: this.rootPath,
        sparseKey: this.sparseKey,
      },
      asSame,
      isInitialOpen
    );
  }

  private renderUi(): void {
    const sp = this.sparse;
    if (!sp) return;

    const shortName = sp.name.split('/').pop() || sp.name;
    const axisOptions = sp.axes
      .map(
        (ax) =>
          `<option value="${ax.index}">${ax.index}: ${escapeHtml(ax.title || ax.name)} (${ax.nbins} bins, [${formatNum(ax.xmin)}, ${formatNum(ax.xmax)}])</option>`
      )
      .join('');

    const cutRows = sp.axes
      .map((ax, d) => {
        const st = this.cuts[d];
        const loVal = binToLowEdge(ax, st.minBin);
        const hiVal = binToUpEdge(ax, st.maxBin);
        const disabledAttr = st.enabled ? '' : 'disabled';
        return `
          <tr class="cut-row ${st.enabled ? 'cut-active' : ''}" data-axis="${d}">
            <td class="cut-check-cell">
              <input type="checkbox" class="cut-enable" data-axis="${d}" ${st.enabled ? 'checked' : ''} title="Enable range cut on axis ${d}" />
            </td>
            <td class="cut-name-cell" title="${escapeHtml(ax.title || ax.name)} (${ax.nbins} bins)">
              <span class="axis-idx">Ax ${d}</span>
              <span class="axis-label">${escapeHtml(ax.title || ax.name)}</span>
            </td>
            <td class="cut-val-cell">
              <input type="number" step="any" class="cut-min-val input-compact" data-axis="${d}" value="${formatNum(loVal)}" ${disabledAttr} title="Min physical value" />
              <span class="cut-dash">&ndash;</span>
              <input type="number" step="any" class="cut-max-val input-compact" data-axis="${d}" value="${formatNum(hiVal)}" ${disabledAttr} title="Max physical value" />
            </td>
            <td class="cut-bin-cell">
              <span class="bin-badge">bins</span>
              <input type="number" step="1" min="0" max="${ax.nbins + 1}" class="cut-min-bin input-bin" data-axis="${d}" value="${st.minBin}" ${disabledAttr} title="Min bin index (1..${ax.nbins})" />
              <span class="cut-dash">..</span>
              <input type="number" step="1" min="0" max="${ax.nbins + 1}" class="cut-max-bin input-bin" data-axis="${d}" value="${st.maxBin}" ${disabledAttr} title="Max bin index (1..${ax.nbins})" />
              <span class="bin-total">/ ${ax.nbins}</span>
            </td>
          </tr>
        `;
      })
      .join('');

    this.container.innerHTML = `
      <div class="sparse-header">
        <div class="sparse-title-wrap">
          <button class="btn-icon sparse-collapse-btn" title="Collapse / expand THnSparse controls">${this.collapsed ? '&#9654;' : '&#9660;'}</button>
          <span class="badge badge-sparse">THnSparse</span>
          <strong class="sparse-name" title="${escapeHtml(sp.name)}">${escapeHtml(shortName)}</strong>
          <span class="sparse-meta">${sp.ndim}D &middot; ${sp.filledBins.toLocaleString()} filled bins &middot; ${formatEntries(sp.entries)} entries</span>
          <span class="sparse-perf"></span>
        </div>
        <button class="btn-icon sparse-close-btn" title="Close THnSparse inspector">&times;</button>
      </div>

      <div class="sparse-body ${this.collapsed ? 'hidden' : ''}">
        <div class="sparse-controls-row">
          <div class="segmented">
            <button class="seg-btn ${this.mode === '1d' ? 'active' : ''}" data-mode="1d">1D Projection</button>
            <button class="seg-btn ${this.mode === '2d' ? 'active' : ''}" data-mode="2d" ${sp.ndim < 2 ? 'disabled' : ''}>2D Projection</button>
          </div>

          <label class="axis-select-wrap">
            <span>X Axis:</span>
            <select id="sparse-axis-x" class="select-compact">${axisOptions}</select>
          </label>

          <label class="axis-select-wrap ${this.mode === '2d' ? '' : 'hidden'}" id="sparse-axis-y-wrap">
            <span>Y Axis:</span>
            <select id="sparse-axis-y" class="select-compact">${axisOptions}</select>
          </label>

          <div class="sparse-actions">
            <label class="toggle-pill compact" title="Automatically re-project when axes or cuts change">
              <input type="checkbox" id="sparse-live" ${this.liveUpdate ? 'checked' : ''} />
              <span>Live</span>
            </label>
            <button id="sparse-reset-cuts" class="btn btn-sm" title="Reset all axis range cuts">Reset Cuts</button>
            <button id="sparse-btn-draw" class="btn btn-primary btn-sm" title="Project and draw on canvas">Project &amp; Draw</button>
            <button id="sparse-btn-same" class="btn btn-accent btn-sm ${this.mode === '2d' ? 'hidden' : ''}" title="Project and overlay ('same') onto current 1D plot">+ Project Same</button>
          </div>
        </div>

        <div class="sparse-cuts-wrap">
          <table class="cuts-table">
            <thead>
              <tr>
                <th>Cut</th>
                <th>Axis</th>
                <th>Value Range (SetRangeUser)</th>
                <th>Bin Range (SetRange)</th>
              </tr>
            </thead>
            <tbody>${cutRows}</tbody>
          </table>
        </div>
      </div>
    `;

    // Set selected axis indices
    const selX = this.container.querySelector('#sparse-axis-x') as HTMLSelectElement | null;
    const selY = this.container.querySelector('#sparse-axis-y') as HTMLSelectElement | null;
    if (selX) selX.value = String(this.axisX);
    if (selY) selY.value = String(this.axisY);

    this.bindEvents();
  }

  private bindEvents(): void {
    const sp = this.sparse;
    if (!sp) return;

    this.container.querySelector('.sparse-close-btn')?.addEventListener('click', () => this.hide());
    this.container.querySelector('.sparse-collapse-btn')?.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      this.renderUi();
    });

    this.container.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = (btn as HTMLElement).dataset.mode as '1d' | '2d';
        if (mode === this.mode) return;
        this.mode = mode;
        if (this.mode === '2d' && this.axisX === this.axisY && sp.ndim > 1) {
          this.axisY = (this.axisX + 1) % sp.ndim;
        }
        this.renderUi();
        if (this.liveUpdate) void this.runProjection(false);
      });
    });

    const selX = this.container.querySelector('#sparse-axis-x') as HTMLSelectElement | null;
    selX?.addEventListener('change', () => {
      this.axisX = Number(selX.value);
      if (this.mode === '2d' && this.axisX === this.axisY && sp.ndim > 1) {
        this.axisY = (this.axisX + 1) % sp.ndim;
        const selY = this.container.querySelector('#sparse-axis-y') as HTMLSelectElement | null;
        if (selY) selY.value = String(this.axisY);
      }
      if (this.liveUpdate) void this.runProjection(false);
    });

    const selY = this.container.querySelector('#sparse-axis-y') as HTMLSelectElement | null;
    selY?.addEventListener('change', () => {
      this.axisY = Number(selY.value);
      if (this.liveUpdate) void this.runProjection(false);
    });

    const liveChk = this.container.querySelector('#sparse-live') as HTMLInputElement | null;
    liveChk?.addEventListener('change', () => {
      this.liveUpdate = liveChk.checked;
    });

    this.container.querySelector('#sparse-reset-cuts')?.addEventListener('click', () => {
      this.cuts = sp.axes.map((ax) => ({ enabled: false, minBin: 1, maxBin: ax.nbins }));
      this.renderUi();
      if (this.liveUpdate) void this.runProjection(false);
    });

    this.container.querySelector('#sparse-btn-draw')?.addEventListener('click', () => {
      void this.runProjection(false);
    });

    this.container.querySelector('#sparse-btn-same')?.addEventListener('click', () => {
      void this.runProjection(true);
    });

    // Cut row bindings
    this.container.querySelectorAll('.cut-enable').forEach((el) => {
      el.addEventListener('change', () => {
        const d = Number((el as HTMLInputElement).dataset.axis);
        this.cuts[d].enabled = (el as HTMLInputElement).checked;
        this.renderUi();
        if (this.liveUpdate) void this.runProjection(false);
      });
    });

    const syncRowFromBins = (d: number) => {
      const ax = sp.axes[d];
      const st = this.cuts[d];
      const row = this.container.querySelector(`.cut-row[data-axis="${d}"]`);
      if (!row) return;
      const minValEl = row.querySelector('.cut-min-val') as HTMLInputElement | null;
      const maxValEl = row.querySelector('.cut-max-val') as HTMLInputElement | null;
      const minBinEl = row.querySelector('.cut-min-bin') as HTMLInputElement | null;
      const maxBinEl = row.querySelector('.cut-max-bin') as HTMLInputElement | null;
      if (minValEl) minValEl.value = formatNum(binToLowEdge(ax, st.minBin));
      if (maxValEl) maxValEl.value = formatNum(binToUpEdge(ax, st.maxBin));
      if (minBinEl) minBinEl.value = String(st.minBin);
      if (maxBinEl) maxBinEl.value = String(st.maxBin);
    };

    this.container.querySelectorAll('.cut-min-val').forEach((el) => {
      el.addEventListener('change', () => {
        const d = Number((el as HTMLInputElement).dataset.axis);
        const val = parseFloat((el as HTMLInputElement).value);
        if (!Number.isFinite(val)) return;
        this.cuts[d].minBin = valueToBin(sp.axes[d], val, true);
        syncRowFromBins(d);
        if (this.liveUpdate) void this.runProjection(false);
      });
    });

    this.container.querySelectorAll('.cut-max-val').forEach((el) => {
      el.addEventListener('change', () => {
        const d = Number((el as HTMLInputElement).dataset.axis);
        const val = parseFloat((el as HTMLInputElement).value);
        if (!Number.isFinite(val)) return;
        // ROOT SetRangeUser: pick bin containing max value
        this.cuts[d].maxBin = valueToBin(sp.axes[d], val, true);
        syncRowFromBins(d);
        if (this.liveUpdate) void this.runProjection(false);
      });
    });

    this.container.querySelectorAll('.cut-min-bin').forEach((el) => {
      el.addEventListener('change', () => {
        const d = Number((el as HTMLInputElement).dataset.axis);
        const b = parseInt((el as HTMLInputElement).value, 10);
        if (!Number.isFinite(b)) return;
        this.cuts[d].minBin = Math.max(0, Math.min(sp.axes[d].nbins + 1, b));
        syncRowFromBins(d);
        if (this.liveUpdate) void this.runProjection(false);
      });
    });

    this.container.querySelectorAll('.cut-max-bin').forEach((el) => {
      el.addEventListener('change', () => {
        const d = Number((el as HTMLInputElement).dataset.axis);
        const b = parseInt((el as HTMLInputElement).value, 10);
        if (!Number.isFinite(b)) return;
        this.cuts[d].maxBin = Math.max(0, Math.min(sp.axes[d].nbins + 1, b));
        syncRowFromBins(d);
        if (this.liveUpdate) void this.runProjection(false);
      });
    });
  }
}

function formatNum(v: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  return String(Number(v.toPrecision(5)));
}

function formatEntries(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
