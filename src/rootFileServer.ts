import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { RootFileDescriptor } from './shared/protocol';

interface RegisteredFile {
  id: string;
  fsPath: string;
  name: string;
}

/**
 * Lightweight loopback HTTP server with full Byte-Range (RFC 7233) support.
 * Runs in the VS Code Extension Host (on the remote machine under Remote-SSH)
 * and streams only the byte ranges JSROOT requests, keeping large .root files fast.
 */
export class RootFileServer {
  private server: http.Server | undefined;
  private port = 0;
  private readonly token = crypto.randomBytes(24).toString('hex');
  private readonly files = new Map<string, RegisteredFile>();

  async start(): Promise<number> {
    if (this.server && this.port > 0) {
      return this.port;
    }

    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
          resolve();
        } else {
          reject(new Error('Failed to bind local ROOT file server'));
        }
      });
    });

    return this.port;
  }

  getPort(): number {
    return this.port;
  }

  registerFile(fsPath: string): RootFileDescriptor {
    // Reuse existing entry if the same path is already registered
    for (const entry of this.files.values()) {
      if (entry.fsPath === fsPath) {
        return this.buildDescriptor(entry);
      }
    }

    const id = crypto.randomBytes(12).toString('hex');
    const entry: RegisteredFile = {
      id,
      fsPath,
      name: path.basename(fsPath),
    };
    this.files.set(id, entry);
    return this.buildDescriptor(entry);
  }

  getDescriptor(id: string): RootFileDescriptor | undefined {
    const entry = this.files.get(id);
    if (!entry) {
      return undefined;
    }
    return this.buildDescriptor(entry);
  }

  unregisterFile(id: string): void {
    this.files.delete(id);
  }

  private buildDescriptor(entry: RegisteredFile): RootFileDescriptor {
    let sizeBytes = 0;
    let mtimeMs = Date.now();
    try {
      const stat = fs.statSync(entry.fsPath);
      sizeBytes = stat.size;
      mtimeMs = stat.mtimeMs;
    } catch {
      // File may be temporarily unavailable
    }

    // Include mtime in URL query so reloading a regenerated .root file bypasses browser cache
    const url = `http://localhost:${this.port}/files/${entry.id}/${encodeURIComponent(entry.name)}?token=${this.token}&v=${Math.floor(mtimeMs)}`;
    return {
      id: entry.id,
      name: entry.name,
      fsPath: entry.fsPath,
      url,
      sizeBytes,
      mtimeMs,
    };
  }

  private setCorsHeaders(res: http.ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, If-Range, Content-Type');
    res.setHeader(
      'Access-Control-Expose-Headers',
      'Accept-Ranges, Content-Length, Content-Range, Last-Modified, ETag'
    );
    res.setHeader('Cache-Control', 'no-store');
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    this.setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end('Method Not Allowed');
      return;
    }

    const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
    if (reqUrl.searchParams.get('token') !== this.token) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    // Expected path: /files/<id>/<filename>
    const parts = reqUrl.pathname.split('/').filter(Boolean);
    if (parts.length < 2 || parts[0] !== 'files') {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const entry = this.files.get(parts[1]);
    if (!entry) {
      res.writeHead(404);
      res.end('File not registered');
      return;
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(entry.fsPath);
    } catch {
      res.writeHead(404);
      res.end('File not found on disk');
      return;
    }

    const fileSize = stat.size;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Last-Modified', stat.mtime.toUTCString());

    const rangeHeader = req.headers.range;

    if (!rangeHeader) {
      res.setHeader('Content-Length', fileSize);
      res.writeHead(200);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(entry.fsPath);
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }

    // Parse Range header: supports single or multiple byte ranges (JSROOT uses multi-range!)
    const match = /^bytes=(.+)$/.exec(rangeHeader.trim());
    if (!match) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      res.writeHead(416);
      res.end();
      return;
    }

    const rawRanges = match[1].split(',').map((s) => s.trim()).filter(Boolean);
    const parsedRanges: Array<{ start: number; end: number }> = [];

    for (const part of rawRanges) {
      const [startStr, endStr] = part.split('-');
      let start: number;
      let end: number;

      if (startStr === '') {
        // suffix-byte-range: -500
        const suffix = parseInt(endStr, 10);
        if (Number.isNaN(suffix) || suffix <= 0) {
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          res.writeHead(416);
          res.end();
          return;
        }
        start = Math.max(0, fileSize - suffix);
        end = fileSize - 1;
      } else {
        start = parseInt(startStr, 10);
        end = endStr === '' ? fileSize - 1 : parseInt(endStr, 10);
        if (
          Number.isNaN(start) ||
          Number.isNaN(end) ||
          start < 0 ||
          start >= fileSize ||
          end < start
        ) {
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          res.writeHead(416);
          res.end();
          return;
        }
        end = Math.min(end, fileSize - 1);
      }
      parsedRanges.push({ start, end });
    }

    if (parsedRanges.length === 1) {
      const { start, end } = parsedRanges[0];
      const chunkSize = end - start + 1;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      res.setHeader('Content-Length', chunkSize);
      res.writeHead(206);
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(entry.fsPath, { start, end });
      stream.on('error', () => res.destroy());
      stream.pipe(res);
      return;
    }

    // Multipart byte ranges (JSROOT frequently issues multi-range GETs when reading keys/chunks)
    const boundary = `ROOTRANGE_${crypto.randomBytes(8).toString('hex')}`;
    const chunks: Buffer[] = [];
    let fd: number | undefined;
    try {
      fd = fs.openSync(entry.fsPath, 'r');
      for (const { start, end } of parsedRanges) {
        const len = end - start + 1;
        const header = Buffer.from(
          `--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${start}-${end}/${fileSize}\r\n\r\n`,
          'ascii'
        );
        const body = Buffer.allocUnsafe(len);
        fs.readSync(fd, body, 0, len, start);
        chunks.push(header, body, Buffer.from('\r\n', 'ascii'));
      }
      chunks.push(Buffer.from(`--${boundary}--\r\n`, 'ascii'));
    } catch {
      res.writeHead(500);
      res.end('Error reading file ranges');
      return;
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }

    const payload = Buffer.concat(chunks);
    res.setHeader('Content-Type', `multipart/byteranges; boundary=${boundary}`);
    res.setHeader('Content-Length', payload.length);
    res.writeHead(206);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(payload);
  }

  dispose(): void {
    if (this.server) {
      this.server.close();
      this.server = undefined;
      this.port = 0;
    }
    this.files.clear();
  }
}
