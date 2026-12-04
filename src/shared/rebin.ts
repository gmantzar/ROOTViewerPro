/**
 * Pure-TypeScript implementations of CERN ROOT's TH1::Rebin(ngroup)
 * and TH2::Rebin2D(nxgroup, nygroup), operating on cloned JSROOT histograms.
 */

function rebinAxis(axis: any, ngroup: number): { oldN: number; newN: number } {
  const oldN: number = axis?.fNbins ?? 1;
  const group = Math.max(1, Math.floor(ngroup));
  if (group <= 1 || oldN <= 1) {
    return { oldN, newN: oldN };
  }

  const newN = Math.max(1, Math.floor(oldN / group));
  const usedOldBins = newN * group;

  if (axis.fXbins && axis.fXbins.length === oldN + 1) {
    const newXbins: number[] = new Array(newN + 1);
    for (let i = 0; i <= newN; i++) {
      newXbins[i] = axis.fXbins[i * group];
    }
    axis.fXbins = newXbins;
    axis.fXmin = newXbins[0];
    axis.fXmax = newXbins[newN];
  } else {
    const oldXmin: number = axis.fXmin ?? 0;
    const oldXmax: number = axis.fXmax ?? 1;
    const binWidth = (oldXmax - oldXmin) / oldN;
    axis.fXmin = oldXmin;
    axis.fXmax = usedOldBins === oldN ? oldXmax : oldXmin + usedOldBins * binWidth;
  }

  axis.fNbins = newN;
  return { oldN, newN };
}

/**
 * Rebins a cloned JSROOT 1D histogram in-place by grouping `ngroup` consecutive bins.
 * Matches CERN ROOT's TH1::Rebin(ngroup) for bin contents, fSumw2 errors,
 * variable/uniform axes, and underflow/overflow (including remainder bins).
 */
export function rebin1DInPlace(obj: any, ngroup: number): any {
  const group = Math.max(1, Math.floor(ngroup));
  if (!obj || !obj.fArray || group <= 1) {
    return obj;
  }

  const oldN: number = obj.fXaxis?.fNbins ?? Math.max(0, obj.fArray.length - 2);
  if (oldN <= 1 || group > oldN) {
    return obj;
  }

  const { newN } = rebinAxis(obj.fXaxis, group);
  const usedOldBins = newN * group;

  const oldArr = obj.fArray;
  const newArr = new Float64Array(newN + 2);

  const hasSumw2 = obj.fSumw2 && obj.fSumw2.length === oldN + 2;
  const oldSw2 = hasSumw2 ? obj.fSumw2 : null;
  const newSw2 = hasSumw2 ? new Float64Array(newN + 2) : null;

  // Underflow
  newArr[0] = oldArr[0] ?? 0;
  if (newSw2 && oldSw2) {
    newSw2[0] = oldSw2[0] ?? 0;
  }

  // Grouped in-range bins
  for (let j = 1; j <= newN; j++) {
    let sum = 0;
    let sum2 = 0;
    const startBin = (j - 1) * group + 1;
    for (let k = 0; k < group; k++) {
      sum += oldArr[startBin + k] ?? 0;
      if (oldSw2) {
        sum2 += oldSw2[startBin + k] ?? 0;
      }
    }
    newArr[j] = sum;
    if (newSw2) {
      newSw2[j] = sum2;
    }
  }

  // Overflow = leftover bins + original overflow
  let ovf = oldArr[oldN + 1] ?? 0;
  let ovf2 = oldSw2 ? (oldSw2[oldN + 1] ?? 0) : 0;
  for (let b = usedOldBins + 1; b <= oldN; b++) {
    ovf += oldArr[b] ?? 0;
    if (oldSw2) {
      ovf2 += oldSw2[b] ?? 0;
    }
  }
  newArr[newN + 1] = ovf;
  if (newSw2) {
    newSw2[newN + 1] = ovf2;
  }

  obj.fArray = newArr;
  obj.fNcells = newN + 2;
  if (newSw2) {
    obj.fSumw2 = newSw2;
  }
  obj.fMaximum = -1111;
  obj.fMinimum = -1111;
  return obj;
}

/**
 * Rebins a cloned JSROOT 2D histogram in-place by grouping `nxgroup` bins along X
 * and `nygroup` bins along Y. Matches CERN ROOT's TH2::Rebin2D(nxgroup, nygroup).
 */
export function rebin2DInPlace(obj: any, nxgroup: number, nygroup: number): any {
  const gx = Math.max(1, Math.floor(nxgroup));
  const gy = Math.max(1, Math.floor(nygroup));
  if (!obj || !obj.fArray || (gx <= 1 && gy <= 1)) {
    return obj;
  }

  const oldNx: number = obj.fXaxis?.fNbins ?? 1;
  const oldNy: number = obj.fYaxis?.fNbins ?? 1;
  const effGx = gx <= oldNx ? gx : 1;
  const effGy = gy <= oldNy ? gy : 1;
  if (effGx <= 1 && effGy <= 1) {
    return obj;
  }

  const { newN: newNx } = rebinAxis(obj.fXaxis, effGx);
  const { newN: newNy } = rebinAxis(obj.fYaxis, effGy);

  const usedOldX = newNx * effGx;
  const usedOldY = newNy * effGy;

  const oldStride = oldNx + 2;
  const newStride = newNx + 2;
  const oldCells = oldStride * (oldNy + 2);
  const newCells = newStride * (newNy + 2);

  const oldArr = obj.fArray;
  const newArr = new Float64Array(newCells);

  const hasSumw2 = obj.fSumw2 && obj.fSumw2.length === oldCells;
  const oldSw2 = hasSumw2 ? obj.fSumw2 : null;
  const newSw2 = hasSumw2 ? new Float64Array(newCells) : null;

  for (let by = 0; by <= oldNy + 1; by++) {
    const newBy =
      by === 0
        ? 0
        : by > usedOldY
          ? newNy + 1
          : Math.floor((by - 1) / effGy) + 1;
    const oldRow = by * oldStride;
    const newRow = newBy * newStride;

    for (let bx = 0; bx <= oldNx + 1; bx++) {
      const newBx =
        bx === 0
          ? 0
          : bx > usedOldX
            ? newNx + 1
            : Math.floor((bx - 1) / effGx) + 1;

      const oldIdx = oldRow + bx;
      const newIdx = newRow + newBx;
      newArr[newIdx] += oldArr[oldIdx] ?? 0;
      if (newSw2 && oldSw2) {
        newSw2[newIdx] += oldSw2[oldIdx] ?? 0;
      }
    }
  }

  obj.fArray = newArr;
  obj.fNcells = newCells;
  if (newSw2) {
    obj.fSumw2 = newSw2;
  }
  obj.fMaximum = -1111;
  obj.fMinimum = -1111;
  return obj;
}
