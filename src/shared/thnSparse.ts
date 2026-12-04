export interface THnSparseAxisInfo {
  index: number;
  name: string;
  title: string;
  nbins: number;
  xmin: number;
  xmax: number;
  xbins: Float64Array | null;
}

export interface AxisRangeCut {
  /** 1-based inclusive min bin (0 = underflow, nbins+1 = overflow) */
  minBin: number;
  /** 1-based inclusive max bin */
  maxBin: number;
}

export interface UnpackedTHnSparse {
  name: string;
  title: string;
  typename: string;
  ndim: number;
  entries: number;
  filledBins: number;
  hasSumw2: boolean;
  axes: THnSparseAxisInfo[];
  /** Row-major flattened coordinates: coords[i * ndim + d] */
  coords: Uint32Array;
  contents: Float64Array;
  sumw2: Float64Array | null;
}

export interface ProjectionOptions {
  /** Optional custom name suffix */
  nameSuffix?: string;
  /** Optional range cuts keyed by axis index */
  cuts?: Record<number, AxisRangeCut | undefined>;
}

let streamerRegistered = false;

/**
 * Registers a custom JSROOT streamer for THnSparseArrayChunk so that
 * `Char_t* fCoordinates` is read as raw unsigned bytes (Uint8Array)
 * instead of being truncated at the first NUL byte as a C string.
 */
export function registerTHnSparseStreamer(
  addUserStreamer: (type: string, streamer: (buf: any, obj: any) => void) => void,
  kUChar: number
): void {
  if (streamerRegistered) {
    return;
  }
  addUserStreamer('THnSparseArrayChunk', (buf: any, obj: any) => {
    obj._typename = 'THnSparseArrayChunk';
    buf.classStreamer(obj, 'TObject');
    obj.fSingleCoordinateSize = buf.ntoi4();
    obj.fCoordinatesSize = buf.ntoi4();
    obj.fCoordinates =
      buf.ntou1() === 1
        ? buf.readFastArray(obj.fCoordinatesSize, kUChar)
        : new Uint8Array(0);
    obj.fContent = buf.readObjectAny();
    obj.fSumw2 = buf.readObjectAny();
  });
  streamerRegistered = true;
}

export function isTHnSparseClassName(typename: string | undefined | null): boolean {
  if (!typename) {
    return false;
  }
  return typename === 'THnSparse' || typename.startsWith('THnSparseT<') || /^THnSparse[DFISCL]$/.test(typename);
}

export function isTHnSparseObject(obj: any): boolean {
  return Boolean(obj && typeof obj === 'object' && isTHnSparseClassName(obj._typename));
}

/**
 * Computes ROOT's THnSparseCompactBinCoord bit width for an axis with `nbins` bins.
 * ROOT allocates bits for (nbins + 2) states using bitLength(nbins + 2).
 */
export function computeAxisBitWidth(nbins: number): number {
  let v = (nbins + 2) >>> 0;
  let bits = 0;
  while (v > 0) {
    bits++;
    v >>>= 1;
  }
  return Math.max(1, bits);
}

export function binToLowEdge(axis: THnSparseAxisInfo, bin: number): number {
  if (bin <= 1) {
    return axis.xmin;
  }
  if (bin > axis.nbins) {
    return axis.xmax;
  }
  if (axis.xbins && axis.xbins.length === axis.nbins + 1) {
    return axis.xbins[bin - 1];
  }
  return axis.xmin + ((bin - 1) * (axis.xmax - axis.xmin)) / axis.nbins;
}

export function binToUpEdge(axis: THnSparseAxisInfo, bin: number): number {
  if (bin < 1) {
    return axis.xmin;
  }
  if (bin >= axis.nbins) {
    return axis.xmax;
  }
  if (axis.xbins && axis.xbins.length === axis.nbins + 1) {
    return axis.xbins[bin];
  }
  return axis.xmin + (bin * (axis.xmax - axis.xmin)) / axis.nbins;
}

export function binToCenter(axis: THnSparseAxisInfo, bin: number): number {
  if (bin < 1) {
    return axis.xmin;
  }
  if (bin > axis.nbins) {
    return axis.xmax;
  }
  return 0.5 * (binToLowEdge(axis, bin) + binToUpEdge(axis, bin));
}

export function valueToBin(axis: THnSparseAxisInfo, value: number, clampToInRange = true): number {
  if (value < axis.xmin) {
    return clampToInRange ? 1 : 0;
  }
  if (value >= axis.xmax) {
    return clampToInRange ? axis.nbins : axis.nbins + 1;
  }
  if (axis.xbins && axis.xbins.length === axis.nbins + 1) {
    // Binary search for variable-width bins
    let lo = 0;
    let hi = axis.nbins;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (axis.xbins[mid + 1] <= value) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return Math.min(axis.nbins, Math.max(1, lo + 1));
  }
  const frac = (value - axis.xmin) / (axis.xmax - axis.xmin);
  const bin = Math.floor(frac * axis.nbins) + 1;
  return Math.min(axis.nbins, Math.max(1, bin));
}

function extractNumericArray(arrObj: any): ArrayLike<number> | null {
  if (!arrObj) {
    return null;
  }
  if (ArrayBuffer.isView(arrObj) || Array.isArray(arrObj)) {
    return arrObj as ArrayLike<number>;
  }
  if (arrObj.fArray && (ArrayBuffer.isView(arrObj.fArray) || Array.isArray(arrObj.fArray))) {
    return arrObj.fArray as ArrayLike<number>;
  }
  return null;
}

/**
 * Unpacks a JSROOT-deserialized THnSparse into flat typed arrays for fast repeated projections.
 */
export function unpackTHnSparse(raw: any): UnpackedTHnSparse {
  const ndim: number = raw.fNdimensions ?? raw.fAxes?.arr?.length ?? 0;
  if (ndim <= 0) {
    throw new Error('THnSparse has 0 dimensions');
  }

  const rawAxes: any[] = raw.fAxes?.arr ?? [];
  const axes: THnSparseAxisInfo[] = [];
  const bitWidths = new Int32Array(ndim);
  const byteOffsets = new Int32Array(ndim);
  const bitShifts = new Int32Array(ndim);
  const bitMasks = new Uint32Array(ndim);
  const bytesToRead = new Int32Array(ndim);

  let bitCursor = 0;
  for (let d = 0; d < ndim; d++) {
    const ax = rawAxes[d];
    const nbins: number = ax?.fNbins ?? 1;
    const rawXbins = extractNumericArray(ax?.fXbins);
    const xbins =
      rawXbins && rawXbins.length === nbins + 1
        ? Float64Array.from(rawXbins)
        : null;

    axes.push({
      index: d,
      name: ax?.fName || `axis${d}`,
      title: (ax?.fTitle || ax?.fName || `Axis ${d}`).trim(),
      nbins,
      xmin: ax?.fXmin ?? 0,
      xmax: ax?.fXmax ?? 1,
      xbins,
    });

    const w = computeAxisBitWidth(nbins);
    bitWidths[d] = w;
    byteOffsets[d] = bitCursor >> 3;
    bitShifts[d] = bitCursor & 7;
    bitMasks[d] = w >= 32 ? 0xffffffff : ((1 << w) - 1) >>> 0;
    bytesToRead[d] = (bitShifts[d] + w + 7) >> 3;
    bitCursor += w;
  }

  const expectedCoordBytes = (bitCursor + 7) >> 3;
  const chunks: any[] = raw.fBinContent?.arr ?? [];
  const chunkSize: number = raw.fChunkSize ?? 16384;
  const totalDeclaredBins: number = raw.fFilledBins ?? 0;

  // Determine exact total filled bins across chunks
  let totalBins = 0;
  let anySumw2 = false;
  for (let c = 0; c < chunks.length; c++) {
    const ch = chunks[c];
    if (!ch) continue;
    const contentArr = extractNumericArray(ch.fContent);
    if (!contentArr) continue;
    const remaining = totalDeclaredBins > 0 ? Math.max(0, totalDeclaredBins - totalBins) : contentArr.length;
    const count = Math.min(contentArr.length, chunkSize, remaining || contentArr.length);
    totalBins += count;
    if (extractNumericArray(ch.fSumw2)) {
      anySumw2 = true;
    }
  }

  const coords = new Uint32Array(totalBins * ndim);
  const contents = new Float64Array(totalBins);
  const sumw2 = anySumw2 ? new Float64Array(totalBins) : null;

  let outIdx = 0;
  for (let c = 0; c < chunks.length; c++) {
    const ch = chunks[c];
    if (!ch) continue;
    const contentArr = extractNumericArray(ch.fContent);
    const sumw2Arr = extractNumericArray(ch.fSumw2);
    const coordBytes: Uint8Array =
      ch.fCoordinates instanceof Uint8Array
        ? ch.fCoordinates
        : new Uint8Array(ch.fCoordinates ?? []);
    if (!contentArr || coordBytes.length === 0) continue;

    const stride: number = ch.fSingleCoordinateSize || expectedCoordBytes;
    const maxBinsInChunk = Math.min(
      contentArr.length,
      Math.floor(coordBytes.length / stride),
      totalBins - outIdx
    );

    for (let i = 0; i < maxBinsInChunk; i++) {
      const baseByte = i * stride;
      const outBase = outIdx * ndim;

      for (let d = 0; d < ndim; d++) {
        const bOff = baseByte + byteOffsets[d];
        const shift = bitShifts[d];
        const nBytes = bytesToRead[d];

        let word = coordBytes[bOff];
        if (nBytes >= 2) word |= coordBytes[bOff + 1] << 8;
        if (nBytes >= 3) word |= coordBytes[bOff + 2] << 16;
        if (nBytes >= 4) word |= coordBytes[bOff + 3] << 24;

        let val: number;
        if (nBytes <= 4) {
          val = ((word >>> shift) & bitMasks[d]) >>> 0;
        } else {
          // Rare >25-bit single axis crossing a 5th byte
          const low = (word >>> shift) >>> 0;
          const high = coordBytes[bOff + 4] << (32 - shift);
          val = ((low | high) & bitMasks[d]) >>> 0;
        }
        coords[outBase + d] = val;
      }

      contents[outIdx] = contentArr[i];
      if (sumw2) {
        sumw2[outIdx] = sumw2Arr ? sumw2Arr[i] : contentArr[i];
      }
      outIdx++;
    }
  }

  return {
    name: raw.fName || 'THnSparse',
    title: raw.fTitle || raw.fName || 'THnSparse',
    typename: raw._typename || 'THnSparse',
    ndim,
    entries: raw.fEntries ?? totalBins,
    filledBins: outIdx,
    hasSumw2: anySumw2,
    axes,
    coords,
    contents,
    sumw2,
  };
}

function formatCutSummary(sparse: UnpackedTHnSparse, cuts: Record<number, AxisRangeCut | undefined>): string {
  const parts: string[] = [];
  for (let d = 0; d < sparse.ndim; d++) {
    const cut = cuts[d];
    if (!cut) continue;
    const ax = sparse.axes[d];
    const lo = binToLowEdge(ax, cut.minBin);
    const hi = binToUpEdge(ax, cut.maxBin);
    const label = ax.title || ax.name;
    parts.push(`${label} [${Number(lo.toPrecision(4))}, ${Number(hi.toPrecision(4))}]`);
  }
  return parts.join(', ');
}

function configureAxis(jsrootAxis: any, info: THnSparseAxisInfo): void {
  jsrootAxis.fName = info.name;
  jsrootAxis.fTitle = info.title;
  jsrootAxis.fNbins = info.nbins;
  jsrootAxis.fXmin = info.xmin;
  jsrootAxis.fXmax = info.xmax;
  if (info.xbins) {
    jsrootAxis.fXbins = Array.from(info.xbins);
  }
}

/**
 * Projects an unpacked THnSparse onto a 1D JSROOT TH1D histogram.
 * Matches CERN ROOT's THnBase::Projection(axisX) behavior for bin contents,
 * errors, range cuts, and underflow/overflow handling.
 */
export function project1D(
  sparse: UnpackedTHnSparse,
  axisX: number,
  createHistogram: (typename: string, nbinsx: number, nbinsy?: number) => any,
  options: ProjectionOptions = {}
): any {
  const axX = sparse.axes[axisX];
  if (!axX) {
    throw new Error(`Invalid projection axis ${axisX}`);
  }

  const cuts = options.cuts ?? {};
  const ndim = sparse.ndim;
  const minCut = new Int32Array(ndim);
  const maxCut = new Int32Array(ndim);
  const hasCut = new Uint8Array(ndim);

  for (let d = 0; d < ndim; d++) {
    const c = cuts[d];
    if (c) {
      hasCut[d] = 1;
      minCut[d] = c.minBin;
      maxCut[d] = c.maxBin;
    }
  }

  const nbinsX = axX.nbins;
  const h = createHistogram('TH1D', nbinsX);
  const arrLen = nbinsX + 2;
  const arr = new Float64Array(arrLen);
  const sw2 = sparse.hasSumw2 ? new Float64Array(arrLen) : null;

  const { coords, contents, sumw2, filledBins } = sparse;
  let tsumw = 0;
  let tsumw2 = 0;
  let tsumwx = 0;
  let tsumwx2 = 0;
  let selectedEntries = 0;

  for (let i = 0; i < filledBins; i++) {
    const base = i * ndim;
    let keep = true;
    for (let d = 0; d < ndim; d++) {
      if (hasCut[d]) {
        const c = coords[base + d];
        if (c < minCut[d] || c > maxCut[d]) {
          keep = false;
          break;
        }
      }
    }
    if (!keep) continue;

    const bx = coords[base + axisX];
    if (bx >= arrLen) continue;

    const val = contents[i];
    const w2 = sumw2 ? sumw2[i] : val;
    arr[bx] += val;
    if (sw2) {
      sw2[bx] += w2;
    }
    selectedEntries += Math.abs(val);

    // ROOT computes stats over in-range bins [1..nbinsX]
    if (bx >= 1 && bx <= nbinsX) {
      const x = binToCenter(axX, bx);
      tsumw += val;
      tsumw2 += w2;
      tsumwx += val * x;
      tsumwx2 += val * x * x;
    }
  }

  h.fArray = arr;
  if (sw2) {
    h.fSumw2 = sw2;
  } else {
    h.fSumw2 = [];
  }

  configureAxis(h.fXaxis, axX);
  h.fYaxis.fTitle = 'Counts';

  const baseName = sparse.name.split('/').pop() || sparse.name;
  const cutSummary = formatCutSummary(sparse, cuts);
  h.fName = `${baseName}_proj_${axisX}${options.nameSuffix ?? ''}`;
  h.fTitle = cutSummary
    ? `${axX.title || axX.name} (${cutSummary})`
    : `${sparse.title} — ${axX.title || axX.name}`;

  h.fEntries = selectedEntries;
  h.fTsumw = tsumw;
  h.fTsumw2 = tsumw2;
  h.fTsumwx = tsumwx;
  h.fTsumwx2 = tsumwx2;
  return h;
}

/**
 * Projects an unpacked THnSparse onto a 2D JSROOT TH2D histogram.
 * Note: axisX maps to the horizontal X-axis, axisY maps to the vertical Y-axis
 * (equivalent to ROOT's THnBase::Projection(axisY, axisX)).
 */
export function project2D(
  sparse: UnpackedTHnSparse,
  axisX: number,
  axisY: number,
  createHistogram: (typename: string, nbinsx: number, nbinsy?: number) => any,
  options: ProjectionOptions = {}
): any {
  const axX = sparse.axes[axisX];
  const axY = sparse.axes[axisY];
  if (!axX || !axY) {
    throw new Error(`Invalid 2D projection axes (${axisX}, ${axisY})`);
  }

  const cuts = options.cuts ?? {};
  const ndim = sparse.ndim;
  const minCut = new Int32Array(ndim);
  const maxCut = new Int32Array(ndim);
  const hasCut = new Uint8Array(ndim);

  for (let d = 0; d < ndim; d++) {
    const c = cuts[d];
    if (c) {
      hasCut[d] = 1;
      minCut[d] = c.minBin;
      maxCut[d] = c.maxBin;
    }
  }

  const nbinsX = axX.nbins;
  const nbinsY = axY.nbins;
  const strideX = nbinsX + 2;
  const arrLen = strideX * (nbinsY + 2);

  const h = createHistogram('TH2D', nbinsX, nbinsY);
  const arr = new Float64Array(arrLen);
  const sw2 = sparse.hasSumw2 ? new Float64Array(arrLen) : null;

  const { coords, contents, sumw2, filledBins } = sparse;
  let tsumw = 0;
  let tsumw2 = 0;
  let tsumwx = 0;
  let tsumwx2 = 0;
  let tsumwy = 0;
  let tsumwy2 = 0;
  let tsumwxy = 0;
  let selectedEntries = 0;

  for (let i = 0; i < filledBins; i++) {
    const base = i * ndim;
    let keep = true;
    for (let d = 0; d < ndim; d++) {
      if (hasCut[d]) {
        const c = coords[base + d];
        if (c < minCut[d] || c > maxCut[d]) {
          keep = false;
          break;
        }
      }
    }
    if (!keep) continue;

    const bx = coords[base + axisX];
    const by = coords[base + axisY];
    if (bx >= strideX || by >= nbinsY + 2) continue;

    const flatIdx = bx + strideX * by;
    const val = contents[i];
    const w2 = sumw2 ? sumw2[i] : val;
    arr[flatIdx] += val;
    if (sw2) {
      sw2[flatIdx] += w2;
    }
    selectedEntries += Math.abs(val);

    if (bx >= 1 && bx <= nbinsX && by >= 1 && by <= nbinsY) {
      const x = binToCenter(axX, bx);
      const y = binToCenter(axY, by);
      tsumw += val;
      tsumw2 += w2;
      tsumwx += val * x;
      tsumwx2 += val * x * x;
      tsumwy += val * y;
      tsumwy2 += val * y * y;
      tsumwxy += val * x * y;
    }
  }

  h.fArray = arr;
  if (sw2) {
    h.fSumw2 = sw2;
  } else {
    h.fSumw2 = [];
  }

  configureAxis(h.fXaxis, axX);
  configureAxis(h.fYaxis, axY);

  const baseName = sparse.name.split('/').pop() || sparse.name;
  const cutSummary = formatCutSummary(sparse, cuts);
  h.fName = `${baseName}_proj_${axisX}_${axisY}${options.nameSuffix ?? ''}`;
  h.fTitle = cutSummary
    ? `${axY.title || axY.name} vs ${axX.title || axX.name} (${cutSummary})`
    : `${axY.title || axY.name} vs ${axX.title || axX.name}`;

  h.fEntries = selectedEntries;
  h.fTsumw = tsumw;
  h.fTsumw2 = tsumw2;
  h.fTsumwx = tsumwx;
  h.fTsumwx2 = tsumwx2;
  h.fTsumwy = tsumwy;
  h.fTsumwy2 = tsumwy2;
  h.fTsumwxy = tsumwxy;
  return h;
}
