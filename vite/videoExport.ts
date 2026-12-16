// Dev-server endpoints for src/export/exportVideo.ts. Raw 10-bit RGB frames posted by the page
// are piped into a local ffmpeg, which writes ProRes 4444 XQ (10-bit 4:4:4) to a .mov. The same
// ffmpeg run decodes what it encoded and measures each frame's PSNR against the frame the page
// sent. Next to the video goes a JSON file with the settings it was rendered from (so it can be
// rendered again, in any format) and the check's results.
//
// Needs ffmpeg 7 or newer, for its loopback decoders (tested with 9.1): found on PATH, or set
// FFMPEG to its path.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";

const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
/** An export with no frame for this long is given up, its ffmpeg stopped and its file deleted. */
const IDLE_MS = 60_000;
/**
 * Lowest acceptable PSNR (dB) of any frame. ProRes 4444 XQ of the mesh gradient measures about
 * 50 dB on average, its loss all in the finest grain; 45 leaves room for frames with more grain.
 */
const MIN_PSNR = 45;

// The frames are sRGB, full range; ProRes stores YUV 4:4:4 with the Rec. 709 matrix, video range.
const SRGB = "range=pc:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=gbr";
const SCALE_FLAGS = "flags=accurate_rnd+full_chroma_int";
const TO_YUV = `scale=out_color_matrix=bt709:out_range=tv:${SCALE_FLAGS},format=yuv444p10le`;
const TO_RGB = `scale=in_color_matrix=bt709:in_range=tv:out_range=pc:${SCALE_FLAGS},format=gbrp10le`;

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

/** Calls `line` for each line ffmpeg writes to stdout. */
const onLines = (proc: ReturnType<typeof ffmpeg>["proc"], line: (text: string) => void) => {
  let partial = "";
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (text: string) => {
    const lines = (partial + text).split("\n");
    partial = lines.pop()!;
    lines.forEach(line);
  });
};

const encodeArgs = ({ width, height, fps }: StartRequest, file: string) => [
  "-loglevel",
  "error",
  // The page's frames, as sent: raw gbrp10le (planar G, B, R; 16-bit little-endian samples).
  ...["-f", "rawvideo", "-pix_fmt", "gbrp10le"],
  ...["-video_size", `${width}x${height}`, "-framerate", String(fps)],
  ...["-i", "pipe:0"],
  // To ProRes's YUV. The tags are set on the frames, which newer ffmpeg takes them from.
  ...["-filter_complex", `[0:v]setparams=${SRGB},${TO_YUV}[enc]`],
  ...["-map", "[enc]", "-c:v", "prores_ks", "-profile:v", "4444xq"],
  ...["-vendor", "apl0", "-y", file],
  // Decode what was encoded and compare it, back in RGB, with what was sent: one line of
  // PSNR per frame on stdout.
  ...["-dec", "0:0", "-filter_complex"],
  `[dec:0]${TO_RGB}[decoded];[0:v]format=gbrp10le[sent];[decoded][sent]psnr=stats_file=-[cmp]`,
  ...["-map", "[cmp]", "-f", "null", "-"],
];

/** Reads the finished file back: how many frames it holds, and ffmpeg's description of it. */
const readBack = async (file: string) => {
  // One line per packet, read without decoding; every ProRes frame is one packet.
  const { proc, done } = ffmpeg([
    ...["-loglevel", "info", "-i", file, "-map", "0:v:0", "-c", "copy", "-f", "framecrc", "-"],
  ]);
  let frames = 0;
  onLines(proc, (line) => {
    if (line.trim() && !line.startsWith("#")) frames++;
  });
  const log = await done;
  return { frames, stream: log.match(/Stream #0:0.*?: Video: (.*)/)?.[1] ?? "" };
};

let versionChecked: Promise<void> | undefined;

/**
 * Fails unless FFMPEG is ffmpeg 7 or newer, which the check needs (its `-dec`); an older one would
 * fail on that option. Development builds ("N-…" or a git hash) are taken as new enough.
 */
const checkVersion = () =>
  (versionChecked ??= new Promise<void>((resolve, reject) =>
    execFile(FFMPEG, ["-version"], (error, stdout) => {
      const version = /^ffmpeg version (\S+)/.exec(stdout)?.[1];
      if (error || !version) {
        versionChecked = undefined;
        return reject(new Error(`could not run ${FFMPEG}: ${error?.message ?? stdout}`));
      }
      const major = /^n?(\d+)\./.exec(version)?.[1];
      if (major && Number(major) < 7) {
        versionChecked = undefined;
        return reject(
          new Error(
            `ffmpeg ${version} is too old: the export needs 7 or newer. Put a newer one first ` +
              `on PATH, or set FFMPEG to its path (found: ${FFMPEG}).`,
          ),
        );
      }
      resolve();
    }),
  ));

/** The commit the export was rendered from, and whether the code had changed since. */
const codeVersion = async (cwd: string) => {
  const git = (args: string[]) =>
    new Promise<string>((resolve) =>
      execFile("git", args, { cwd }, (error, stdout) => resolve(error ? "" : stdout.trim())),
    );
  const [commit, changes] = await Promise.all([
    git(["rev-parse", "--short", "HEAD"]),
    git(["status", "--porcelain"]),
  ]);
  return commit ? { commit, uncommittedChanges: changes !== "" } : null;
};

interface StartRequest {
  name: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  /** What the page rendered the frames from, saved in the settings file. */
  render: Record<string, unknown>;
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
    typeof b.render === "object" &&
    b.render !== null;
  if (!ok) throw new HttpError(400, `bad export: ${JSON.stringify(body)}`);
  return b as StartRequest;
};

interface Session {
  request: StartRequest;
  file: string;
  frameBytes: number;
  received: number;
  /** PSNR (dB) of each frame encoded so far; Infinity where identical. */
  psnr: number[];
  proc: ReturnType<typeof ffmpeg>["proc"];
  done: Promise<string>;
  idle?: ReturnType<typeof setTimeout>;
}

/** The check of a finished export, as the page and the settings file get it. */
const checkResult = (psnr: number[], frames: number, framesInFile: number) => {
  const framesBelow = psnr.flatMap((p, frame) => (p < MIN_PSNR ? [frame] : []));
  const finite = psnr.filter(Number.isFinite);
  // JSON has no Infinity: null stands for "identical to what was sent".
  const db = (n: number) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  return {
    passed:
      framesBelow.length === 0 && psnr.length === frames && framesInFile === frames,
    threshold: MIN_PSNR,
    minPsnr: db(psnr.reduce((min, p) => Math.min(min, p), Infinity)),
    meanPsnr: db(finite.reduce((sum, p) => sum + p, 0) / finite.length),
    framesBelow,
    framesMeasured: psnr.length,
    framesInFile,
  };
};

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
    const root = server.config.root;
    const outDir = path.resolve(root, dir);
    const sessions = new Map<string, Session>();
    const log = (message: string) =>
      server.config.logger.info(`[video-export] ${message}`);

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
        await checkVersion();
        await mkdir(outDir, { recursive: true });
        const { name, width, height, fps } = request;
        const file = path.join(
          outDir,
          `${name}-${timestamp()}-${width}x${height}-${fps}fps.mov`,
        );
        const { proc, done } = ffmpeg(encodeArgs(request, file));
        // Fails here, rather than on the first frame, if ffmpeg cannot be run.
        await Promise.race([once(proc, "spawn"), done]);
        // A write after ffmpeg has exited fails as EPIPE; `done` reports why it exited.
        proc.stdin.on("error", () => {});

        const psnr: number[] = [];
        onLines(proc, (line) => {
          const value = /psnr_avg:(\S+)/.exec(line)?.[1];
          if (value) psnr.push(value === "inf" ? Infinity : Number(value));
        });

        const id = randomUUID();
        const s: Session = {
          request,
          file,
          frameBytes: width * height * 3 * 2,
          received: 0,
          psnr,
          proc,
          done,
        };
        sessions.set(id, s);
        waitForFrames(id, s);
        log(`${path.relative(root, file)}: ${request.frames} frames`);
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
        const [{ size }, file, code] = await Promise.all([
          stat(s.file),
          readBack(s.file),
          codeVersion(root),
        ]);
        const { width, height, fps, render } = s.request;
        const check = checkResult(s.psnr, s.received, file.frames);
        const settingsFile = s.file.replace(/\.mov$/, ".json");
        await writeFile(
          settingsFile,
          JSON.stringify(
            {
              video: path.basename(s.file),
              created: new Date().toISOString(),
              code,
              render,
              output: {
                format: "ProRes 4444 XQ",
                width,
                height,
                fps,
                frames: s.received,
                stream: file.stream,
              },
              check,
            },
            null,
            2,
          ) + "\n",
        );
        log(
          `${path.relative(root, s.file)}: ${s.received} frames, ${(size / 1e6).toFixed(1)} MB, ` +
            `PSNR min ${check.minPsnr} dB, check ${check.passed ? "passed" : "FAILED"}`,
        );
        return { file: s.file, settingsFile, bytes: size, stream: file.stream, check };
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
