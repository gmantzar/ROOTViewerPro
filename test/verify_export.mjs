import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import esbuild from 'esbuild';
import { openFile } from 'jsroot';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const testFile = path.join(rootDir, 'file_extension', 'AnalysisResults_2025_LXi_Bminus.root');

const built = await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'shared', 'exportData.ts')],
  bundle: true,
  format: 'esm',
  write: false,
});
const dataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
const { generateCsv, generateMatplotlibPython } = await import(dataUrl);

const file = await openFile(testFile);
const hSE = await file.readObject('femto-pair-v0-cascade/V0Cascade/SE/Analysis/hKstar');
const hME = await file.readObject('femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstar');
const h2 = await file.readObject('femto-pair-v0-cascade/V0Cascade/ME/Analysis/hMass1VsMass2');

const ctx1d = {
  rebinX: 1,
  rebinY: 1,
  normalized: false,
  targetArea: 1,
  useBinWidth: false,
  logX: false,
  logY: true,
  logZ: false,
  grid: true,
  showLegend: true,
};

const items1d = [
  {
    label: 'Same Event k*',
    fileName: 'AnalysisResults_2025_LXi_Bminus.root',
    rootPath: 'femto-pair-v0-cascade/V0Cascade/SE/Analysis/hKstar',
    kind: '1d',
    drawOpt: 'hist',
    colorCss: '#0000ff',
    obj: hSE,
  },
  {
    label: 'Mixed Event k*',
    fileName: 'AnalysisResults_2025_LXi_Bminus.root',
    rootPath: 'femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstar',
    kind: '1d',
    drawOpt: 'E1',
    colorCss: '#ff0000',
    obj: hME,
  },
];

const csv1d = generateCsv(items1d, ctx1d);
const csv1dRows = csv1d.trim().split('\n').filter((l) => !l.startsWith('#'));
if (csv1dRows.length !== 601) {
  throw new Error(`Expected 601 CSV rows (1 header + 600 bins), got ${csv1dRows.length}`);
}
console.log(`[PASS] 1D overlaid CSV: ${csv1dRows.length} rows, header="${csv1dRows[0]}"`);

const py1d = generateMatplotlibPython(items1d, ctx1d);

const ctx2d = { ...ctx1d, logY: false, logZ: true };
const items2d = [
  {
    label: 'm1 vs m2',
    fileName: 'AnalysisResults_2025_LXi_Bminus.root',
    rootPath: 'femto-pair-v0-cascade/V0Cascade/ME/Analysis/hMass1VsMass2',
    kind: '2d',
    drawOpt: 'colz',
    colorCss: '#0000ff',
    obj: h2,
  },
];

const csv2d = generateCsv(items2d, ctx2d);
const csv2dRows = csv2d.trim().split('\n').filter((l) => !l.startsWith('#'));
if (csv2dRows.length !== 110 * 130 + 1) {
  throw new Error(`Expected ${110 * 130 + 1} 2D CSV rows, got ${csv2dRows.length}`);
}
console.log(`[PASS] 2D CSV: ${csv2dRows.length} rows, header="${csv2dRows[0]}"`);

const py2d = generateMatplotlibPython(items2d, ctx2d);

// Execute both generated Python scripts in a temp dir with MPLBACKEND=Agg
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'root-viewer-mpl-'));
try {
  const py1Path = path.join(tmpDir, 'test_1d.py');
  const py2Path = path.join(tmpDir, 'test_2d.py');
  fs.writeFileSync(py1Path, py1d.replace('root_plot.png', 'out_1d.png'));
  fs.writeFileSync(py2Path, py2d.replace('root_plot.png', 'out_2d.png'));

  const runPy = (scriptPath) =>
    execFileSync(
      'zsh',
      [
        '-c',
        `source /Users/georgios/.conda_init.sh && conda activate femtoroot && MPLBACKEND=Agg python3 "${scriptPath}"`,
      ],
      { cwd: tmpDir, encoding: 'utf8' }
    );

  runPy(py1Path);
  runPy(py2Path);

  const s1 = fs.statSync(path.join(tmpDir, 'out_1d.png')).size;
  const s2 = fs.statSync(path.join(tmpDir, 'out_2d.png')).size;
  if (s1 < 1000 || s2 < 1000) {
    throw new Error(`Generated PNGs look unexpectedly small: ${s1}, ${s2}`);
  }
  console.log(`[PASS] Executed generated Matplotlib 1D & 2D scripts in femtoroot (PNG sizes: ${s1} B, ${s2} B)`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
