import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';

const watch = process.argv.includes('--watch');

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function syncStaticAssets() {
  fs.mkdirSync('dist', { recursive: true });
  fs.copyFileSync('src/webview/styles.css', 'dist/webview.css');

  const jsrootTarget = path.join('dist', 'jsroot', 'modules', 'main.mjs');
  if (!fs.existsSync(jsrootTarget)) {
    console.log('Copying JSROOT modules and fonts to dist/jsroot ...');
    copyDirSync('node_modules/jsroot/modules', 'dist/jsroot/modules');
    copyDirSync('node_modules/jsroot/fonts', 'dist/jsroot/fonts');
  }
}

/**
 * Rewrites `import ... from 'jsroot'` and `'jsroot/io'` inside the webview bundle
 * to load directly from the copied offline ESM modules in `dist/jsroot/modules/`.
 */
const jsrootWebviewPlugin = {
  name: 'jsroot-webview-external',
  setup(build) {
    build.onResolve({ filter: /^jsroot(\/.*)?$/ }, (args) => {
      const map = {
        jsroot: './jsroot/modules/main.mjs',
        'jsroot/io': './jsroot/modules/io.mjs',
        'jsroot/core': './jsroot/modules/core.mjs',
        'jsroot/draw': './jsroot/modules/draw.mjs',
      };
      const target = map[args.path];
      if (!target) {
        return null;
      }
      return { path: target, external: true };
    });
  },
};

syncStaticAssets();

const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  sourcemap: true,
};

const webviewConfig = {
  entryPoints: ['src/webview/index.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  outfile: 'dist/webview.js',
  plugins: [jsrootWebviewPlugin],
  sourcemap: true,
};

if (watch) {
  const [extCtx, webCtx] = await Promise.all([
    esbuild.context(extensionConfig),
    esbuild.context(webviewConfig),
  ]);
  await Promise.all([extCtx.watch(), webCtx.watch()]);
  console.log('Watching extension and webview builds...');
} else {
  await Promise.all([esbuild.build(extensionConfig), esbuild.build(webviewConfig)]);
  console.log('Build complete: dist/extension.js, dist/webview.js, dist/webview.css, dist/jsroot/');
}
