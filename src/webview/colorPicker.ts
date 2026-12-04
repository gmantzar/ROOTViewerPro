export interface RootColorDef {
  root: number;
  name: string;
  css: string;
}

/**
 * Standard CERN ROOT basic TColor palette (from TColor.h).
 * Organized into high-contrast, commonly used analysis colors across every ROOT hue.
 */
export const ROOT_TCOLOR_PALETTE: RootColorDef[] = [
  // Neutrals
  { root: 1,   name: 'kBlack',     css: '#000000' },
  { root: 923, name: 'kGray+3',    css: '#333333' },
  { root: 922, name: 'kGray+2',    css: '#666666' },
  { root: 921, name: 'kGray+1',    css: '#999999' },
  { root: 920, name: 'kGray',      css: '#cccccc' },
  { root: 28,  name: 'kBrown (28)', css: '#8c7559' },

  // Blues & Azures
  { root: 600, name: 'kBlue',      css: '#0000ff' },
  { root: 601, name: 'kBlue+1',    css: '#0000cc' },
  { root: 602, name: 'kBlue+2',    css: '#000099' },
  { root: 596, name: 'kBlue-4',    css: '#3366ff' },
  { root: 860, name: 'kAzure',     css: '#3399ff' },
  { root: 862, name: 'kAzure+2',   css: '#0066cc' },

  // Reds & Pinks
  { root: 632, name: 'kRed',       css: '#ff0000' },
  { root: 633, name: 'kRed+1',     css: '#cc0000' },
  { root: 634, name: 'kRed+2',     css: '#990000' },
  { root: 628, name: 'kRed-4',     css: '#ff6666' },
  { root: 900, name: 'kPink',      css: '#ff3399' },
  { root: 907, name: 'kPink+7',    css: '#cc0066' },

  // Greens & Teals
  { root: 416, name: 'kGreen',     css: '#00ff00' },
  { root: 417, name: 'kGreen+1',   css: '#00cc00' },
  { root: 418, name: 'kGreen+2',   css: '#009900' },
  { root: 419, name: 'kGreen+3',   css: '#006600' },
  { root: 840, name: 'kTeal',      css: '#00cc99' },
  { root: 843, name: 'kTeal+3',    css: '#006666' },

  // Oranges & Yellows
  { root: 800, name: 'kOrange',    css: '#ff9900' },
  { root: 801, name: 'kOrange+1',  css: '#ff6600' },
  { root: 807, name: 'kOrange+7',  css: '#ff3300' },
  { root: 797, name: 'kOrange-3',  css: '#ffcc33' },
  { root: 400, name: 'kYellow',    css: '#ffff00' },
  { root: 402, name: 'kYellow+2',  css: '#999900' },

  // Cyans, Violets & Magentas
  { root: 432, name: 'kCyan',      css: '#00ffff' },
  { root: 433, name: 'kCyan+1',    css: '#00cccc' },
  { root: 434, name: 'kCyan+2',    css: '#009999' },
  { root: 880, name: 'kViolet',    css: '#9933ff' },
  { root: 881, name: 'kViolet+1',  css: '#6600cc' },
  { root: 616, name: 'kMagenta',   css: '#ff00ff' },
  { root: 617, name: 'kMagenta+1', css: '#cc00cc' },
  { root: 618, name: 'kMagenta+2', css: '#990099' },
  { root: 820, name: 'kSpring',    css: '#66ff33' },
  { root: 824, name: 'kSpring+4',  css: '#339933' },
  { root: 867, name: 'kAzure+7',   css: '#0099ff' },
  { root: 635, name: 'kRed+3',     css: '#660000' },
];

/** Default auto-assignment sequence for overlaid curves */
export const DEFAULT_OVERLAY_COLOR_SEQUENCE: number[] = [
  600, // kBlue
  632, // kRed
  418, // kGreen+2
  801, // kOrange+1
  880, // kViolet
  434, // kCyan+2
  617, // kMagenta+1
  1,   // kBlack
  843, // kTeal+3
  862, // kAzure+2
];

export function rootColorToCss(rootColor: number): string {
  const found = ROOT_TCOLOR_PALETTE.find((c) => c.root === rootColor);
  return found ? found.css : '#2563eb';
}

export function rootColorToName(rootColor: number): string {
  const found = ROOT_TCOLOR_PALETTE.find((c) => c.root === rootColor);
  return found ? `${found.name} (${found.root})` : `Color ${rootColor}`;
}

/**
 * Lightweight singleton popover showing the ROOT TColor palette.
 */
export class ColorPickerPopover {
  private el: HTMLElement | null = null;
  private cleanupListeners: (() => void) | null = null;

  close(): void {
    if (this.cleanupListeners) {
      this.cleanupListeners();
      this.cleanupListeners = null;
    }
    if (this.el) {
      this.el.remove();
      this.el = null;
    }
  }

  open(
    anchorEl: HTMLElement,
    currentColor: number,
    currentLabel: string,
    callbacks: {
      onSelectColor: (rootColor: number) => void;
      onChangeLabel: (newLabel: string) => void;
    }
  ): void {
    this.close();

    const pop = document.createElement('div');
    pop.className = 'color-popover';

    const header = document.createElement('div');
    header.className = 'color-popover-header';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'color-popover-title';
    titleSpan.textContent = 'TColor';
    const previewLabel = document.createElement('span');
    previewLabel.className = 'color-popover-current';
    previewLabel.textContent = rootColorToName(currentColor);
    header.appendChild(titleSpan);
    header.appendChild(previewLabel);
    pop.appendChild(header);

    const grid = document.createElement('div');
    grid.className = 'color-popover-grid';

    for (const c of ROOT_TCOLOR_PALETTE) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `color-cell ${c.root === currentColor ? 'selected' : ''}`;
      btn.style.backgroundColor = c.css;
      btn.title = `${c.name} (${c.root})`;

      btn.addEventListener('mouseenter', () => {
        previewLabel.textContent = `${c.name} (${c.root})`;
      });
      btn.addEventListener('mouseleave', () => {
        previewLabel.textContent = rootColorToName(currentColor);
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.close();
        callbacks.onSelectColor(c.root);
      });
      grid.appendChild(btn);
    }

    pop.appendChild(grid);

    // Manual Legend Name Editor below color selection
    const labelSection = document.createElement('div');
    labelSection.className = 'color-popover-label-section';

    const labelCaption = document.createElement('label');
    labelCaption.className = 'color-popover-label-caption';
    labelCaption.textContent = 'Legend name';
    labelSection.appendChild(labelCaption);

    const labelRow = document.createElement('div');
    labelRow.className = 'color-popover-label-row';

    const labelInput = document.createElement('input');
    labelInput.type = 'text';
    labelInput.className = 'color-popover-label-input';
    labelInput.value = currentLabel;
    labelInput.placeholder = 'Legend label...';

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'btn btn-primary btn-sm';
    applyBtn.textContent = 'OK';

    const commitLabel = () => {
      const trimmed = labelInput.value.trim();
      if (trimmed && trimmed !== currentLabel) {
        callbacks.onChangeLabel(trimmed);
      }
      this.close();
    };

    labelInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commitLabel();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.close();
      }
    });
    applyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      commitLabel();
    });

    labelRow.appendChild(labelInput);
    labelRow.appendChild(applyBtn);
    labelSection.appendChild(labelRow);
    pop.appendChild(labelSection);

    document.body.appendChild(pop);
    this.el = pop;

    // Position near anchor while keeping inside viewport bounds
    const rect = anchorEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + popRect.width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - popRect.width - 8);
    }
    if (top + popRect.height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - popRect.height - 6);
    }
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;

    const onDocClick = (e: MouseEvent) => {
      if (this.el && !this.el.contains(e.target as Node) && e.target !== anchorEl) {
        this.close();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.close();
      }
    };

    const timer = window.setTimeout(() => {
      document.addEventListener('mousedown', onDocClick);
      document.addEventListener('keydown', onKeyDown);
    }, 0);

    this.cleanupListeners = () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }
}
