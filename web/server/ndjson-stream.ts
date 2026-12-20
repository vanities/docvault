// One way to stream NDJSON progress to a client that may leave before the work is done.
//
// The progress routes (crypto balances and gains, the broker refresh, the SnapTrade sync and
// parse-all) each wrote straight to the stream controller. Once the client went away (a job's
// 5-minute read budget, a closed tab), the next write threw "Invalid state: Controller is
// already closed". The shared crypto sweep caught that and logged a warning on every event
// left (17 lines on 2026-12-17 and 12-18, while Etherscan's Polygon reads were slow), and in
// the broker and SnapTrade routes the throw ended the refresh before its cache was saved.
import { createLogger } from './logger.js';

const log = createLogger('Stream');

export interface NdjsonWriter {
  /** Writes one line. Once the client has gone it drops the line instead; it never throws. */
  send(data: unknown): void;
  /** False once the client has gone, for work that only that client wanted. */
  readonly open: boolean;
}

/**
 * Streams the lines `produce` sends as `application/x-ndjson`. Work that should outlive the
 * request (a cache refresh, a sweep other readers share) just keeps calling `send`; work only
 * this client wanted checks `open` and stops. An error `produce` throws errors the stream, so
 * the client sees a failed read rather than one that simply ended.
 */
export function ndjsonResponse(
  label: string,
  produce: (out: NdjsonWriter) => Promise<void>,
  headers: Record<string, string> = {}
): Response {
  const encoder = new TextEncoder();
  let open = true;
  let dropped = 0;
  const gone = (why: string) => {
    if (!open) return;
    open = false;
    log.info(`[${label}] client went away (${why}); finishing without it`);
  };
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const out: NdjsonWriter = {
        send(data) {
          if (!open) {
            dropped++;
            return;
          }
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(data)}\n`));
          } catch (err) {
            gone(err instanceof Error ? err.message : String(err));
            dropped++;
          }
        },
        get open() {
          return open;
        },
      };
      const t0 = performance.now();
      try {
        await produce(out);
      } catch (err) {
        log.error(`[${label}] failed: ${err instanceof Error ? err.message : String(err)}`);
        if (open) {
          open = false;
          try {
            controller.error(err);
          } catch {
            // The client left at the same moment; there is no one to tell.
          }
        }
        return;
      } finally {
        if (dropped) {
          log.info(
            `[${label}] done ${Math.round(performance.now() - t0)}ms after starting; ${dropped} line(s) dropped after the client left`
          );
        }
      }
      if (open) {
        open = false;
        try {
          controller.close();
        } catch {
          // The client left between the last write and the close.
        }
      }
    },
    cancel(reason) {
      gone(reason ? `cancelled: ${String(reason)}` : 'cancelled');
    },
  });
  return new Response(body, {
    headers: { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache', ...headers },
  });
}
