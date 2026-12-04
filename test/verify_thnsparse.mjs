import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import esbuild from 'esbuild';
import { openFile, createHistogram } from 'jsroot';
import { addUserStreamer, kUChar } from 'jsroot/io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const testFile = path.join(rootDir, 'file_extension', 'AnalysisResults_2025_LXi_Bminus.root');
const sparsePath = 'femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstarVsMtVsMass1VsMass2';

// Transpile src/shared/thnSparse.ts into an in-memory ESM module via esbuild
const built = await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'shared', 'thnSparse.ts')],
  bundle: true,
  format: 'esm',
  write: false,
});
const dataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
const {
  registerTHnSparseStreamer,
  unpackTHnSparse,
  project1D,
  project2D,
  valueToBin,
} = await import(dataUrl);

registerTHnSparseStreamer(addUserStreamer, kUChar);

// 1. Read & unpack via JSROOT + our unpacker
const t0 = performance.now();
const file = await openFile(testFile);
const raw = await file.readObject(sparsePath);
const t1 = performance.now();
const sparse = unpackTHnSparse(raw);
const t2 = performance.now();

console.log(`JSROOT readObject: ${(t1 - t0).toFixed(1)} ms`);
console.log(`Unpack (${sparse.filledBins.toLocaleString()} bins, ${sparse.ndim}D): ${(t2 - t1).toFixed(1)} ms`);

// Case A: Full 1D projection onto axis 0 (k*)
const t3 = performance.now();
const p0 = project1D(sparse, 0, createHistogram);
const t4 = performance.now();
console.log(`Project 1D (axis 0, full): ${(t4 - t3).toFixed(1)} ms`);

// Case B: 1D projection onto axis 0 (k*) with mass cuts on axis 2 (m1) and axis 3 (m2)
const cutM1Min = valueToBin(sparse.axes[2], 1.110);
const cutM1Max = valueToBin(sparse.axes[2], 1.120);
const cutM2Min = valueToBin(sparse.axes[3], 1.315);
const cutM2Max = valueToBin(sparse.axes[3], 1.330);
console.log(`Range cuts: axis2 bins [${cutM1Min}, ${cutM1Max}], axis3 bins [${cutM2Min}, ${cutM2Max}]`);

const t5 = performance.now();
const p0Cut = project1D(sparse, 0, createHistogram, {
  cuts: {
    2: { minBin: cutM1Min, maxBin: cutM1Max },
    3: { minBin: cutM2Min, maxBin: cutM2Max },
  },
});
const t6 = performance.now();
console.log(`Project 1D (axis 0, mass cuts): ${(t6 - t5).toFixed(1)} ms`);

// Case C: 2D projection onto (axis 2 = m1 [X], axis 3 = m2 [Y]) with cut on axis 0 (k* in [0, 0.5])
const cutKstarMin = valueToBin(sparse.axes[0], 0.0);
const cutKstarMax = valueToBin(sparse.axes[0], 0.5);
const t7 = performance.now();
const p2d = project2D(sparse, 2, 3, createHistogram, {
  cuts: {
    0: { minBin: cutKstarMin, maxBin: cutKstarMax },
  },
});
const t8 = performance.now();
console.log(`Project 2D (axis 2 vs 3, k* cut): ${(t8 - t7).toFixed(1)} ms`);

// 2. Ask real CERN ROOT for the exact same 3 projections
const rootMacro = `
{
  auto f = TFile::Open("${testFile}");
  auto h = (THnSparse*)f->Get("${sparsePath}");

  // Case A
  auto p0 = h->Projection(0);
  std::cout << "CASE_A ";
  for (int b = 0; b <= p0->GetNbinsX() + 1; ++b) {
    std::cout << p0->GetBinContent(b) << (b <= p0->GetNbinsX() ? "," : "\\n");
  }

  // Case B
  h->GetAxis(2)->SetRange(${cutM1Min}, ${cutM1Max});
  h->GetAxis(3)->SetRange(${cutM2Min}, ${cutM2Max});
  auto p0c = h->Projection(0);
  std::cout << "CASE_B ";
  for (int b = 0; b <= p0c->GetNbinsX() + 1; ++b) {
    std::cout << p0c->GetBinContent(b) << (b <= p0c->GetNbinsX() ? "," : "\\n");
  }

  // Reset ranges & Case C: Projection(yDim=3, xDim=2)
  h->GetAxis(2)->SetRange(0, 0);
  h->GetAxis(3)->SetRange(0, 0);
  h->GetAxis(0)->SetRange(${cutKstarMin}, ${cutKstarMax});
  auto p2 = h->Projection(3, 2);
  std::cout << "CASE_C ";
  int nx = p2->GetNbinsX();
  int ny = p2->GetNbinsY();
  for (int by = 0; by <= ny + 1; ++by) {
    for (int bx = 0; bx <= nx + 1; ++bx) {
      std::cout << p2->GetBinContent(bx, by);
      if (!(by == ny + 1 && bx == nx + 1)) std::cout << ",";
    }
  }
  std::cout << "\\n";
}
`;

const rootOut = execFileSync('/opt/homebrew/bin/root', ['-l', '-b', '-q', '-e', rootMacro], {
  encoding: 'utf8',
  maxBuffer: 50 * 1024 * 1024,
});

function parseLine(prefix) {
  const line = rootOut.split('\n').find((l) => l.startsWith(prefix));
  if (!line) throw new Error(`Missing ${prefix} in ROOT output`);
  return line.slice(prefix.length).trim().split(',').map(Number);
}

function compareArrays(label, jsArr, rootArr, tol = 1e-6) {
  if (jsArr.length !== rootArr.length) {
    throw new Error(`${label}: length mismatch (js=${jsArr.length}, root=${rootArr.length})`);
  }
  let maxDiff = 0;
  let mismatches = 0;
  let firstMismatch = null;
  let sumJs = 0;
  let sumRoot = 0;
  for (let i = 0; i < jsArr.length; i++) {
    sumJs += jsArr[i];
    sumRoot += rootArr[i];
    const diff = Math.abs(jsArr[i] - rootArr[i]);
    if (diff > maxDiff) maxDiff = diff;
    if (diff > tol) {
      mismatches++;
      if (!firstMismatch) {
        firstMismatch = { i, js: jsArr[i], root: rootArr[i], diff };
      }
    }
  }
  console.log(
    `[${mismatches === 0 ? 'PASS' : 'FAIL'}] ${label}: ${jsArr.length} bins, sum(JS)=${sumJs}, sum(ROOT)=${sumRoot}, maxDiff=${maxDiff}`
  );
  if (mismatches > 0) {
    console.error(`  ${mismatches} mismatches; first:`, firstMismatch);
    process.exitCode = 1;
  }
}

compareArrays('Case A: 1D Projection(0) full', p0.fArray, parseLine('CASE_A '));
compareArrays('Case B: 1D Projection(0) with m1 & m2 cuts', p0Cut.fArray, parseLine('CASE_B '));
compareArrays('Case C: 2D Projection(3,2) with k* cut', p2d.fArray, parseLine('CASE_C '));
