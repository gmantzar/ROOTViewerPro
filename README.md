# ROOT Viewer Pro (VS Code Extension)

A fast, offline-capable CERN ROOT file viewer for VS Code and **VS Code Remote-SSH**, built on **JSROOT** with zero dependency on a remote ROOT installation.

## Key Features
- **`THnSparse` Interactive Projections**: Reads `THnSparseT<TArray*>` directly from `.root` files via a custom JSROOT `THnSparseArrayChunk` byte-stream unpacker, supporting:
  - 1D and 2D projections onto any axis / axis pair
  - Per-axis range cuts in physical coordinates (`SetRangeUser`) or bin indices (`SetRange`)
  - Live projection updates & **`+ Project Same`** to overlay different slices directly
- **`Draw("same")` Superimposition**:
  - `Shift+Click` any histogram, click its **`+ Same`** button, or toggle **Draw Same Mode**
  - Automatic high-contrast ROOT colors, automatic Y-axis rescaling (no clipping), interactive `TLegend`, per-curve draw options (`hist`, `E1`, `P`, `L`, `colz`), visibility toggles, and color cycling
- **Cross-File `"same"`**:
  - Click **`+ Add File`** in the sidebar to open additional `.root` files in the same viewer and superimpose histograms across files
- **Normalize to Area**:
  - One-click **Normalize Area** toggle with configurable target area (default `1`) and optional **`/dx`** (`Integral("width")`) mode, with exact `fSumw2` uncertainty scaling
- **Remote-SSH Ready**:
  - Uses `"extensionKind": ["workspace"]` with a tokenized loopback HTTP Byte-Range server so large `.root` files on remote PCs load only the requested chunks.

## Installation (Private Use)

1. Build & package the `.vsix`:
   ```bash
   npm install
   npm run package
   ```
2. Install locally in VS Code:
   ```bash
   code --install-extension root-viewer-pro-0.1.0.vsix
   ```
3. **For VS Code Remote-SSH**:
   - Connect to your remote PC in VS Code, open the Extensions view (`Cmd/Ctrl+Shift+X`), click `...` → **Install from VSIX...**, and select `root-viewer-pro-0.1.0.vsix` (or copy the `.vsix` to the remote PC and run `code --install-extension root-viewer-pro-0.1.0.vsix` in the VS Code remote terminal).
4. Open any `.root` file (or right-click → **Open With...** → **ROOT Viewer Pro**).

## Verification Tests
```bash
npm run typecheck
npm run test:thnsparse
node test/verify_e2e.mjs
```
