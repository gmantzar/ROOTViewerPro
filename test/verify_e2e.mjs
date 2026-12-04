import path from 'path';
import { fileURLToPath } from 'url';
import esbuild from 'esbuild';
import { openFile, createHistogram } from 'jsroot';
import { addUserStreamer, kUChar } from 'jsroot/io';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const testFile = path.join(rootDir, 'file_extension', 'AnalysisResults_2025_LXi_Bminus.root');

async function importTs(relPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(rootDir, relPath)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    write: false,
  });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`;
  return import(dataUrl);
}

const { RootFileServer } = await importTs('src/rootFileServer.ts');
const { registerTHnSparseStreamer, unpackTHnSparse, project1D } = await importTs('src/shared/thnSparse.ts');

registerTHnSparseStreamer(addUserStreamer, kUChar);

// 1. Test RootFileServer with JSROOT HTTP byte-range client
const server = new RootFileServer();
const port = await server.start();
const desc = server.registerFile(testFile);
console.log(`RootFileServer listening on port ${port}, serving ${desc.name} (${desc.sizeBytes} bytes)`);

try {
  // Replace localhost with 127.0.0.1 for Node fetch/xhr2 reliability
  const url = desc.url.replace('localhost', '127.0.0.1');
  const t0 = performance.now();
  const tfile = await openFile(url);
  console.log(`[PASS] JSROOT opened file over HTTP byte-range server in ${(performance.now() - t0).toFixed(1)} ms (${tfile.fKeys.length} top keys)`);

  // Read TH1F from SE and ME (cross-object "same" test)
  const hSE = await tfile.readObject('femto-pair-v0-cascade/V0Cascade/SE/Analysis/hKstar');
  const hME = await tfile.readObject('femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstar');
  console.log(`[PASS] Read SE/hKstar (${hSE._typename}, entries=${hSE.fEntries}) & ME/hKstar (${hME._typename}, entries=${hME.fEntries})`);

  // Read THnSparse over HTTP byte-range server and project
  const t1 = performance.now();
  const rawSparse = await tfile.readObject('femto-pair-v0-cascade/V0Cascade/ME/Analysis/hKstarVsMtVsMass1VsMass2');
  const sparse = unpackTHnSparse(rawSparse);
  const p0 = project1D(sparse, 0, createHistogram);
  console.log(`[PASS] Read + unpacked + projected THnSparse over HTTP in ${(performance.now() - t1).toFixed(1)} ms (sum=${p0.fArray.reduce((a, b) => a + b, 0)})`);

  // Verify token security (403 on bad token)
  const badRes = await fetch(url.replace(/token=[^&]+/, 'token=invalid'));
  if (badRes.status !== 403) {
    throw new Error(`Expected 403 for invalid token, got ${badRes.status}`);
  }
  console.log('[PASS] Unauthorized request properly rejected with HTTP 403');
} finally {
  server.dispose();
}
