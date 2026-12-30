// Streaming SSR for async server components: a page tree that embeds async children suspends,
// so non-streaming renderToString throws. Collect the stream until every boundary is ready —
// exactly what the server render does.
import { Writable } from 'node:stream';
import type { ReactNode } from 'react';
import { renderToPipeableStream } from 'react-dom/server';

export function renderAsync(node: ReactNode): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let html = '';
    const sink = new Writable({
      write(chunk, _enc, cb) {
        html += chunk;
        cb();
      },
    });
    const { pipe } = renderToPipeableStream(node, {
      onAllReady() {
        pipe(sink);
        sink.end(() => resolve(html));
      },
      onError(e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    });
  });
}
