// The Web Worker of /try/ (spec 9.6). The picked files are read here and nowhere else, and further copies of
// it solve the proof of work. It never uses the network, and its response headers forbid it to load or contact
// anything (default-src 'none', see jobs/src/publish/headers.ts). So it must stay one file without imports.
import { solvePowChunk } from '@keeprate/protocol';
import { type Scan, scanUpload, sharePayloads } from './analysis';
import type { Reply, Request } from './messages';

const POW_CHUNK = 8192;

let scan: Scan | undefined;

const send = (reply: Reply): void => self.postMessage(reply);

function solve({ job, first, step }: Extract<Request, { type: 'pow' }>): string {
  for (let chunk = first; ; chunk += step) {
    const nonce = solvePowChunk({ ...job, start: chunk * POW_CHUNK, count: POW_CHUNK });
    if (nonce !== undefined) return nonce;
  }
}

async function handle(request: Request): Promise<Reply> {
  switch (request.type) {
    case 'scan': {
      scan = undefined;
      let sent = 0;
      scan = await scanUpload(request.plan, request.now, (done) => {
        // Not one message per file: a large folder has thousands.
        if (done - sent >= 10) {
          sent = done;
          send({ type: 'progress', done });
        }
      });
      return { type: 'scan', summary: scan.summary };
    }
    case 'payload':
      if (!scan) return { type: 'failed' };
      return { type: 'payload', payloads: await sharePayloads(scan, request.catalog, request.client) };
    case 'pow':
      return { type: 'pow', nonce: solve(request) };
  }
}

self.addEventListener('message', (event: MessageEvent<Request>) => {
  // The error itself is not passed on: it could quote a file.
  void handle(event.data).then(send, () => send({ type: 'failed' }));
});
