export interface RootFileDescriptor {
  id: string;
  name: string;
  fsPath: string;
  url: string;
  sizeBytes: number;
  mtimeMs: number;
}

export type HostToWebviewMessage =
  | {
      type: 'init';
      files: RootFileDescriptor[];
    }
  | {
      type: 'fileAdded';
      file: RootFileDescriptor;
    }
  | {
      type: 'fileRemoved';
      fileId: string;
    }
  | {
      type: 'fileUpdated';
      file: RootFileDescriptor;
    }
  | {
      type: 'error';
      message: string;
    };

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'requestAddFile' }
  | { type: 'removeFile'; fileId: string }
  | { type: 'refreshFile'; fileId: string }
  | { type: 'saveImage'; suggestedName: string; data: string; isBase64: boolean };
