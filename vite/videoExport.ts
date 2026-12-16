// Dev-server endpoints for src/export/exportVideo.ts. Raw frames posted by the page are piped
// into a local ffmpeg, which writes lossless 10-bit HEVC (x265, RGB planes, no chroma
// subsampling) to an mp4. When the page is done, the file is decoded again and each frame's
// SHA-256 sent back, so the page can check the round trip against what it sent.
//
// ffmpeg 5.1 or newer, with libx265, is found on PATH; or set FFMPEG to its path.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, rm, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";

const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
/** An export with no frame for this long is given up, its ffmpeg stopped and its file deleted. */
const IDLE_MS = 60_000;
const PRESETS = [
  "ultrafast",
  "superfast",
  "veryfast",
  "faster",
  "fast",
  "medium",
  "slow",
  "slower",
  "veryslow",
  "placebo",
];

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Runs ffmpeg; `done` settles when it exits, rejecting with its log unless it succeeded. */
const ffmpeg = (args: string[]) => {
  const proc = spawn(FFMPEG, ["-hide_banner", "-nostats", ...args]);
  let log = "";
  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (text: string) => {
    log = (log + text).slice(-64_000);
  });
  const done = new Promise<string>((resolve, reject) => {
    proc.on("error", (error) =>
      reject(new Error(`could not run ${FFMPEG}: ${error.message}`)),
    );
    proc.on("close", (code) => {
      if (code === 0) return resolve(log);
      // Windows reports crashes as NTSTATUS codes, which read better in hex (0xC0000142).
      const status =
        code !== null && code > 255 ? `0x${code.toString(16).toUpperCase()}` : code;
      reject(new Error(`ffmpeg exited with ${status}: ${log.trim() || "no output"}`));
    });
  });
  // Rejections are handled where `done` is awaited; this keeps an early exit from
  // crashing the dev server as an unhandled rejection first.
  done.catch(() => {});
  return { proc, done };
};

const encodeArgs = (
  { width, height, fps, preset }: StartRequest,
  file: string,
) => [
  "-loglevel",
  "error",
  // The page's frames, as sent: raw gbrp10le (planar G, B, R; 16-bit little-endian samples).
  ...["-f", "rawvideo", "-pix_fmt", "gbrp10le"],
  ...["-video_size", `${width}x${height}`, "-framerate", String(fps)],
  ...["-i", "pipe:0"],
  // Tagged full-range sRGB. Set on the frames, because newer ffmpeg (7+) takes the encoder's
  // colour tags from them and would write "unknown" for raw input.
  ...["-vf", "setparams=range=pc:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=gbr"],
  // Lossless HEVC coded as RGB, so no colour conversion touches the samples.
  ...["-c:v", "libx265", "-preset", preset, "-pix_fmt", "gbrp10le"],
  ...["-x265-params", "lossless=1:log-level=error"],
  // hvc1 rather than hev1, which Apple's players need.
  ...["-tag:v", "hvc1", "-y", file],
];

/** Decodes `file` to gbrp10le, which is the HEVC decoder's own output for it, and hashes each frame. */
const decodedFrameHashes = async (file: string, frameBytes: number) => {
  const { proc, done } = ffmpeg([
    ...["-loglevel", "info", "-i", file, "-map", "0:v:0"],
    ...["-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gbrp10le"],
    "pipe:1",
  ]);
  const hashes: string[] = [];
  let hash = createHash("sha256");
  let filled = 0;
  for await (const chunk of proc.stdout as AsyncIterable<Buffer>) {
    for (let offset = 0; offset < chunk.length; ) {
      const n = Math.min(chunk.length - offset, frameBytes - filled);
      hash.update(chunk.subarray(offset, offset + n));
      offset += n;
      filled += n;
      if (filled === frameBytes) {
        hashes.push(hash.digest("hex"));
        hash = createHash("sha256");
        filled = 0;
      }
    }
  }
  const log = await done;
  if (filled) hashes.push(`${filled} bytes left over`);
  const stream = log.match(/Stream #0:0.*?: Video: (.*)/)?.[1] ?? "";
  return { hashes, stream };
};

interface StartRequest {
  name: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  preset: string;
}

const count = (n: unknown, max: number) =>
  Number.isInteger(n) && (n as number) > 0 && (n as number) <= max;

const parseStart = (body: unknown): StartRequest => {
  const b = body as Partial<StartRequest>;
  const ok =
    typeof b.name === "string" &&
    /^[\w-]+$/.test(b.name) &&
    count(b.width, 16384) &&
    count(b.height, 16384) &&
    count(b.frames, 10_000_000) &&
    typeof b.fps === "number" &&
    b.fps > 0 &&
    b.fps <= 1000 &&
    PRESETS.includes(b.preset!);
  if (!ok) throw new HttpError(400, `bad export: ${JSON.stringify(body)}`);
  return b as StartRequest;
};

interface Session {
  file: string;
  frameBytes: number;
  frames: number;
  received: number;
  proc: ReturnType<typeof ffmpeg>["proc"];
  done: Promise<string>;
  idle?: ReturnType<typeof setTimeout>;
}

const readBody = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const send = (res: ServerResponse, status: number, body?: unknown) => {
  res.statusCode = status;
  if (body === undefined) return res.end();
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
};

/** Local time as 2026-12-16T14-03-22. */
const timestamp = () => {
  const d = new Date();
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 19).replaceAll(":", "-");
};

export const videoExport = ({ dir = "exports" } = {}): Plugin => ({
  name: "video-export",
  apply: "serve",
  configureServer(server) {
    const outDir = path.resolve(server.config.root, dir);
    const sessions = new Map<string, Session>();

    const session = (id: string | null) => {
      const s = id ? sessions.get(id) : undefined;
      if (!s) throw new HttpError(404, `no export ${id}`);
      return s;
    };

    const cancel = async (id: string) => {
      const s = sessions.get(id);
      if (!s) return;
      sessions.delete(id);
      clearTimeout(s.idle);
      s.proc.kill();
      await s.done.catch(() => {});
      await rm(s.file, { force: true });
    };

    const waitForFrames = (id: string, s: Session) => {
      clearTimeout(s.idle);
      s.idle = setTimeout(() => {
        server.config.logger.warn(`[video-export] ${id}: no frames, giving up`);
        void cancel(id);
      }, IDLE_MS);
    };

    const routes: Record<
      string,
      (req: IncomingMessage, id: string | null) => Promise<unknown>
    > = {
      async start(req) {
        const request = parseStart(JSON.parse(await readBody(req)));
        await mkdir(outDir, { recursive: true });
        const { name, width, height, fps } = request;
        const file = path.join(
          outDir,
          `${name}-${timestamp()}-${width}x${height}-${fps}fps.mp4`,
        );
        const { proc, done } = ffmpeg(encodeArgs(request, file));
        // Fails here, rather than on the first frame, if ffmpeg cannot be run.
        await Promise.race([once(proc, "spawn"), done]);
        // A write after ffmpeg has exited fails as EPIPE; `done` reports why it exited.
        proc.stdin.on("error", () => {});

        const id = randomUUID();
        const s: Session = {
          file,
          frameBytes: width * height * 3 * 2,
          frames: request.frames,
          received: 0,
          proc,
          done,
        };
        sessions.set(id, s);
        waitForFrames(id, s);
        server.config.logger.info(
          `[video-export] ${path.relative(server.config.root, file)}: ${request.frames} frames`,
        );
        return { id, file };
      },

      async frame(req, id) {
        const s = session(id);
        clearTimeout(s.idle);
        let bytes = 0;
        try {
          // Leaving the loop early keeps the connection, so the error response gets through:
          // a dropped connection makes Chrome resend the frame, which hides the real error.
          for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            bytes += (chunk as Buffer).length;
            if (bytes > s.frameBytes) break;
            // Wait for ffmpeg to take the data, so the page sends no faster than it encodes.
            if (!s.proc.stdin.write(chunk)) {
              await Promise.race([once(s.proc.stdin, "drain"), s.done]);
            }
          }
          if (bytes !== s.frameBytes) {
            throw new HttpError(
              400,
              `frame of ${bytes} bytes, not ${s.frameBytes}`,
            );
          }
        } catch (error) {
          await cancel(id!);
          // Read the rest of the frame before answering.
          if (!req.readableEnded) {
            req.resume();
            await once(req, "end").catch(() => {});
          }
          throw error;
        }
        s.received++;
        waitForFrames(id!, s);
        return undefined;
      },

      async finish(_req, id) {
        const s = session(id);
        clearTimeout(s.idle);
        sessions.delete(id!);
        s.proc.stdin.end();
        try {
          await s.done;
        } catch (error) {
          await rm(s.file, { force: true });
          throw error;
        }
        const { size } = await stat(s.file);
        const { hashes, stream } = await decodedFrameHashes(
          s.file,
          s.frameBytes,
        );
        server.config.logger.info(
          `[video-export] ${path.relative(server.config.root, s.file)}: ${s.received} frames, ${(size / 1e6).toFixed(1)} MB`,
        );
        return { file: s.file, bytes: size, stream, hashes };
      },

      async abort(_req, id) {
        if (id) await cancel(id);
        return undefined;
      },
    };

    server.middlewares.use("/__video-export", (req, res, next) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const route = routes[url.pathname.slice(1)];
      if (!route || req.method !== "POST") return next();
      route(req, url.searchParams.get("id")).then(
        (body) => send(res, body === undefined ? 204 : 200, body),
        (error: Error) => {
          server.config.logger.error(`[video-export] ${error.message}`);
          res.statusCode = error instanceof HttpError ? error.status : 500;
          res.end(error.message);
        },
      );
    });

    server.httpServer?.on("close", () => {
      for (const id of sessions.keys()) void cancel(id);
    });
  },
});
