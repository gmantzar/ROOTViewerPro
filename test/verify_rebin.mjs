import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import esbuild from 'esbuild';
import { openFile, clone } from 'jsroot';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const testFile = path.join(rootDir, 'file_extension', 'AnalysisResults_2025_LXi_Bminus.root');

const built = await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'shared', 'rebin.ts')],
  bundle: true,
  format: 'esm',
  write: false,
});
const dataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
const { rebin1DInPlace, rebin2DInPlace } = await import(dataUrl);

const file = await openFile(testFile);
const h1Orig = await file.readObject('femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstar');
const h2Orig = await file.readObject('femto-pair-v0-cascade/V0Cascade/ME/Analysis/hMass1VsMass2');

// Case 1: TH1 even divisor (600 / 5 = 120)
const h1Reb5 = rebin1DInPlace(clone(h1Orig), 5);
// Case 2: TH1 odd/non-divisor (600 / 7 = 85, 5 remainder bins)
const h1Reb7 = rebin1DInPlace(clone(h1Orig), 7);
// Case 3: TH2 Rebin2D(3, 4) (110/3=36 rem 2, 130/4=32 rem 2)
const h2Reb34 = rebin2DInPlace(clone(h2Orig), 3, 4);

const rootMacro = `
{
  std::cout << std::setprecision(15);
  auto f = TFile::Open("${testFile}");
  auto h1a = (TH1*)f->Get("femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstar")->Clone("h1a");
  h1a->Rebin(5);
  std::cout << "H1_5 " << h1a->GetNbinsX() << " " << h1a->GetXaxis()->GetXmax() << " ";
  for (int b = 0; b <= h1a->GetNbinsX() + 1; ++b) {
    std::cout << h1a->GetBinContent(b) << (b <= h1a->GetNbinsX() ? "," : "\\n");
  }

  auto h1b = (TH1*)f->Get("femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstar")->Clone("h1b");
  h1b->Rebin(7);
  std::cout << "H1_7 " << h1b->GetNbinsX() << " " << h1b->GetXaxis()->GetXmax() << " ";
  for (int b = 0; b <= h1b->GetNbinsX() + 1; ++b) {
    std::cout << h1b->GetBinContent(b) << (b <= h1b->GetNbinsX() ? "," : "\\n");
  }

  auto h2 = (TH2*)f->Get("femto-pair-v0-cascade/V0Cascade/ME/Analysis/hMass1VsMass2")->Clone("h2r");
  h2->Rebin2D(3, 4);
  int nx = h2->GetNbinsX();
  int ny = h2->GetNbinsY();
  std::cout << "H2_34 " << nx << " " << ny << " " << h2->GetXaxis()->GetXmax() << " " << h2->GetYaxis()->GetXmax() << " ";
  for (int by = 0; by <= ny + 1; ++by) {
    for (int bx = 0; bx <= nx + 1; ++bx) {
      std::cout << h2->GetBinContent(bx, by);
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

function check1D(prefix, label, jsH) {
  const line = rootOut.split('\n').find((l) => l.startsWith(prefix));
  const parts = line.slice(prefix.length).trim().split(' ');
  const rN = Number(parts[0]);
  const rXmax = Number(parts[1]);
  const rArr = parts[2].split(',').map(Number);

  if (jsH.fXaxis.fNbins !== rN) throw new Error(`${label}: nbins mismatch ${jsH.fXaxis.fNbins} vs ${rN}`);
  if (Math.abs(jsH.fXaxis.fXmax - rXmax) > 1e-5) {
    throw new Error(`${label}: xmax mismatch ${jsH.fXaxis.fXmax} vs ${rXmax}`);
  }
  let maxDiff = 0;
  for (let i = 0; i < rArr.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(jsH.fArray[i] - rArr[i]));
  }
  console.log(`[${maxDiff <= 1e-4 ? 'PASS' : 'FAIL'}] ${label}: nbins=${rN}, xmax=${rXmax}, maxDiff=${maxDiff}`);
  if (maxDiff > 1e-4) process.exitCode = 1;
}

check1D('H1_5 ', 'TH1 Rebin(5)', h1Reb5);
check1D('H1_7 ', 'TH1 Rebin(7) with remainder', h1Reb7);

{
  const line = rootOut.split('\n').find((l) => l.startsWith('H2_34 '));
  const parts = line.slice('H2_34 '.length).trim().split(' ');
  const rNx = Number(parts[0]);
  const rNy = Number(parts[1]);
  const rXmax = Number(parts[2]);
  const rYmax = Number(parts[3]);
  const rArr = parts[4].split(',').map(Number);

  if (h2Reb34.fXaxis.fNbins !== rNx || h2Reb34.fYaxis.fNbins !== rNy) {
    throw new Error(`TH2 Rebin2D(3,4): nbins mismatch`);
  }
  if (Math.abs(h2Reb34.fXaxis.fXmax - rXmax) > 1e-5 || Math.abs(h2Reb34.fYaxis.fXmax - rYmax) > 1e-5) {
    throw new Error(`TH2 Rebin2D(3,4): xmax/ymax mismatch`);
  }
  let maxDiff = 0;
  for (let i = 0; i < rArr.length; i++) {
    maxDiff = Math.max(maxDiff, Math.abs(h2Reb34.fArray[i] - rArr[i]));
  }
  console.log(`[${maxDiff <= 1e-4 ? 'PASS' : 'FAIL'}] TH2 Rebin2D(3,4) with remainders: ${rNx}x${rNy}, maxDiff=${maxDiff}`);
  if (maxDiff > 1e-4) process.exitCode = 1;
}
