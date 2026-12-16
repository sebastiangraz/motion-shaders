// Dev-server endpoints for src/export/exportVideo.ts. Raw 10-bit RGB frames posted by the page
// are piped into a local ffmpeg, which writes them in one of FORMATS: ProRes 4444 XQ, H.264 or a
// 16-bit PNG sequence. The same ffmpeg run decodes what it encoded and measures each frame's PSNR
// against the frame the page sent. Next to the output goes a JSON file with the settings it was
// rendered from (so it can be rendered again, in any format) and the check's results.
//
// Needs ffmpeg 7 or newer, for its loopback decoders (tested with 9.1): found on PATH, or set
// FFMPEG to its path.
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";

const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
/** An export with no frame for this long is given up, its ffmpeg stopped and its output deleted. */
const IDLE_MS = 60_000;

// The frames are sRGB, full range. YUV formats store them with the Rec. 709 matrix, video range.
const SRGB = "setparams=range=pc:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=gbr";
const SCALE_FLAGS = "flags=accurate_rnd+full_chroma_int";
const toYuv = (pixFmt: string) =>
  `scale=out_color_matrix=bt709:out_range=tv:${SCALE_FLAGS},format=${pixFmt}`;
const FROM_YUV = `scale=in_color_matrix=bt709:in_range=tv:out_range=pc:${SCALE_FLAGS},format=gbrp10le`;

interface Format {
  label: string;
  /** The extension of the file, or null for a folder of numbered images. */
  extension: string | null;
  /** Filters from the frames as sent (gbrp10le) to what the encoder takes. */
  toEncoder: string;
  /** Filters from what the decoder gives back to gbrp10le, to compare with the frames sent. */
  fromDecoder: string;
  encoder: string[];
  /**
   * Lowest acceptable PSNR (dB) of any frame; null when every frame must come back identical.
   * Each is a few dB below what the mesh gradient measures, to allow for grainier settings.
   */
  minPsnr: number | null;
  /** Width and height must be even (4:2:0 chroma). */
  even?: boolean;
}

const FORMATS = {
  // 10-bit 4:4:4 for editing; about 50 dB, all of the loss in the finest grain.
  prores: {
    label: "ProRes 4444 XQ",
    extension: ".mov",
    toEncoder: toYuv("yuv444p10le"),
    fromDecoder: FROM_YUV,
    encoder: ["-c:v", "prores_ks", "-profile:v", "4444xq", "-vendor", "apl0"],
    minPsnr: 45,
  },
  // 8-bit 4:2:0, which every player takes; about 41 dB. 4:2:0 alone caps it at 43.5 dB, and
  // a lower crf mostly makes the file bigger.
  h264: {
    label: "H.264",
    extension: ".mp4",
    toEncoder: toYuv("yuv420p"),
    fromDecoder: FROM_YUV,
    encoder: [
      ...["-c:v", "libx264", "-preset", "slow", "-crf", "10", "-profile:v", "high"],
      // The index up front, so it plays while it downloads.
      ...["-movflags", "+faststart"],
    ],
    minPsnr: 35,
    even: true,
  },
  // 16-bit RGB, which holds the 10-bit frames exactly.
  png: {
    label: "PNG sequence",
    extension: null,
    toEncoder: "format=rgb48be",
    fromDecoder: "format=gbrp10le",
    encoder: ["-c:v", "png", "-pred", "paeth"],
    minPsnr: null,
  },
} satisfies Record<string, Format>;

type FormatId = keyof typeof FORMATS;

const isFormatId = (id: unknown): id is FormatId =>
  typeof id === "string" && Object.hasOwn(FORMATS, id);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** An exit code as ffmpeg's failures read best, with a hint where the cause is known. */
const exitStatus = (code: number | string | null | undefined) => {
  if (typeof code !== "number" || code <= 255) return String(code);
  // Windows reports crashes as NTSTATUS codes, which read better in hex (0xC0000142).
  const status = `0x${code.toString(16).toUpperCase()}`;
  return code === 0xc0000142
    ? `${status} (it could not start: restart the dev server from a terminal)`
    : status;
};

/**
 * Spawn options for ffmpeg. Hidden, so that Windows gives it a console of its own: one inherited
 * from a dev server whose terminal has closed makes it fail to start (0xC0000142).
 */
const SPAWN = { windowsHide: true };

/** Runs ffmpeg; `done` settles when it exits, rejecting with its log unless it succeeded. */
const ffmpeg = (args: string[]) => {
  const proc = spawn(FFMPEG, ["-hide_banner", "-nostats", ...args], SPAWN);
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
      reject(new Error(`ffmpeg exited with ${exitStatus(code)}: ${log.trim() || "no output"}`));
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

let versionChecked: Promise<void> | undefined;

/**
 * Fails unless FFMPEG is ffmpeg 7 or newer, which the check needs (its `-dec`); an older one would
 * fail on that option. Development builds ("N-…" or a git hash) are taken as new enough.
 */
const checkVersion = () =>
  (versionChecked ??= new Promise<void>((resolve, reject) =>
    execFile(FFMPEG, ["-version"], SPAWN, (error, stdout, stderr) => {
      const version = /^ffmpeg version (\S+)/.exec(stdout)?.[1];
      if (error || !version) {
        versionChecked = undefined;
        const why = error
          ? "code" in error && typeof error.code === "number"
            ? `exited with ${exitStatus(error.code)}: ${stderr.trim() || "no output"}`
            : error.message
          : `unexpected output: ${stdout.slice(0, 200)}`;
        return reject(new Error(`could not run ${FFMPEG} -version: ${why}`));
      }
      const major = /^n?(\d+)\./.exec(version)?.[1];
      if (major && Number(major) < 7) {
        versionChecked = undefined;
        return reject(
          new Error(
            `ffmpeg ${version} is too old: the export needs 7 or newer. ` +
              (process.env.FFMPEG
                ? `Set FFMPEG (now ${FFMPEG}) to a newer one.`
                : "This is the first ffmpeg on the dev server's PATH, as it was when the " +
                  "server started: put a newer one first and restart the server, or set " +
                  "FFMPEG to a newer one's path."),
          ),
        );
      }
      resolve();
    }),
  ));

/** Where an export writes: a file, or a folder of numbered images. */
interface Output {
  /** The path, without extension, that the output and its settings file are named from. */
  base: string;
  /** The file or folder. */
  path: string;
  /** What ffmpeg writes and reads: the file, or the images' pattern. */
  target: string;
  /** Options that go before `target` when it is ffmpeg's input. */
  inputOptions: string[];
  /** Options that go before `target` when it is ffmpeg's output. */
  outputOptions: string[];
  /** The settings file next to it. */
  settings: string;
}

const output = (base: string, format: Format, frames: number, fps: number): Output => {
  if (format.extension) {
    const file = base + format.extension;
    return {
      base,
      path: file,
      target: file,
      inputOptions: [],
      outputOptions: [],
      settings: `${base}.json`,
    };
  }
  // Numbered from 0, as the settings file counts frames, and padded so the names sort.
  const digits = Math.max(5, String(frames - 1).length);
  return {
    base,
    path: base,
    target: path.join(base, `frame_%0${digits}d.png`),
    inputOptions: ["-framerate", String(fps), "-start_number", "0"],
    outputOptions: ["-start_number", "0"],
    settings: `${base}.json`,
  };
};

const exists = (file: string) => stat(file).then(
  () => true,
  () => false,
);

/**
 * `base`, or else `base-2`, `base-3`, …: the first that no export, finished or running, is named
 * from. Exports started in the same second would otherwise share a name.
 */
const uniqueBase = async (base: string, running: Iterable<string>) => {
  const taken = new Set(running);
  const extensions = Object.values(FORMATS as Record<string, Format>).map((f) => f.extension ?? "");
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (taken.has(candidate)) continue;
    const paths = [`${candidate}.json`, ...extensions.map((ext) => candidate + ext)];
    if (!(await Promise.all(paths.map(exists))).includes(true)) return candidate;
  }
};

const encodeArgs = (
  { width, height, fps }: StartRequest,
  format: Format,
  out: Output,
) => [
  "-loglevel",
  "error",
  // The page's frames, as sent: raw gbrp10le (planar G, B, R; 16-bit little-endian samples).
  ...["-f", "rawvideo", "-pix_fmt", "gbrp10le"],
  ...["-video_size", `${width}x${height}`, "-framerate", String(fps)],
  ...["-i", "pipe:0"],
  // The colour tags are set on the frames, which newer ffmpeg takes them from.
  ...["-filter_complex", `[0:v]${SRGB},${format.toEncoder}[enc]`],
  ...["-map", "[enc]", ...format.encoder, ...out.outputOptions, "-y", out.target],
  // Decode what was encoded and compare it, back in 10-bit RGB, with what was sent: one line of
  // PSNR per frame on stdout.
  ...["-dec", "0:0", "-filter_complex"],
  `[dec:0]${format.fromDecoder}[decoded];[0:v]format=gbrp10le[sent];` +
    `[decoded][sent]psnr=stats_file=-[cmp]`,
  ...["-map", "[cmp]", "-f", "null", "-"],
];

/** Reads the output back: how many frames it holds, and ffmpeg's description of them. */
const readBack = async (out: Output) => {
  // One line per packet, read without decoding; every frame of these formats is one packet.
  const { proc, done } = ffmpeg([
    ...["-loglevel", "info", ...out.inputOptions, "-i", out.target],
    ...["-map", "0:v:0", "-c", "copy", "-f", "framecrc", "-"],
  ]);
  let frames = 0;
  onLines(proc, (line) => {
    if (line.trim() && !line.startsWith("#")) frames++;
  });
  const log = await done;
  return { frames, stream: log.match(/Stream #0:0.*?: Video: (.*)/)?.[1] ?? "" };
};

/** Bytes in a file, or in all the files of a folder. */
const sizeOf = async (target: string): Promise<number> => {
  const info = await stat(target);
  if (!info.isDirectory()) return info.size;
  const names = await readdir(target);
  const sizes = await Promise.all(names.map((name) => sizeOf(path.join(target, name))));
  return sizes.reduce((sum, size) => sum + size, 0);
};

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
  format: FormatId;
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
    isFormatId(b.format) &&
    count(b.width, 16384) &&
    count(b.height, 16384) &&
    count(b.frames, 10_000_000) &&
    typeof b.fps === "number" &&
    b.fps > 0 &&
    b.fps <= 1000 &&
    typeof b.render === "object" &&
    b.render !== null;
  if (!ok) throw new HttpError(400, `bad export: ${JSON.stringify(body)}`);
  const format: Format = FORMATS[b.format!];
  if (format.even && (b.width! % 2 || b.height! % 2)) {
    throw new HttpError(400, `${format.label} needs an even width and height`);
  }
  return b as StartRequest;
};

interface Session {
  request: StartRequest;
  format: Format;
  out: Output;
  frameBytes: number;
  received: number;
  /** PSNR (dB) of each frame encoded so far; Infinity where identical. */
  psnr: number[];
  proc: ReturnType<typeof ffmpeg>["proc"];
  done: Promise<string>;
  idle?: ReturnType<typeof setTimeout>;
}

/** The check of a finished export, as the page and the settings file get it. */
const checkResult = (
  { minPsnr }: Format,
  psnr: number[],
  frames: number,
  framesInFile: number,
) => {
  const framesBelow = psnr.flatMap((p, frame) =>
    (minPsnr === null ? p !== Infinity : p < minPsnr) ? [frame] : [],
  );
  const finite = psnr.filter(Number.isFinite);
  // JSON has no Infinity: null stands for "identical to what was sent".
  const db = (n: number) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
  return {
    passed:
      framesBelow.length === 0 && psnr.length === frames && framesInFile === frames,
    /** null: every frame must be identical. */
    threshold: minPsnr,
    minPsnr: db(psnr.reduce((min, p) => Math.min(min, p), Infinity)),
    /** null when every frame is identical. */
    meanPsnr: finite.length
      ? db(finite.reduce((sum, p) => sum + p, 0) / finite.length)
      : null,
    framesIdentical: psnr.length - finite.length,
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

    // The file or folder was made for this export alone, so all of it goes.
    const remove = (out: Output) => rm(out.path, { recursive: true, force: true });

    const cancel = async (id: string) => {
      const s = sessions.get(id);
      if (!s) return;
      sessions.delete(id);
      clearTimeout(s.idle);
      s.proc.kill();
      await s.done.catch(() => {});
      await remove(s.out);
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
        const { name, width, height, fps, frames } = request;
        const format: Format = FORMATS[request.format];
        const base = await uniqueBase(
          path.join(outDir, `${name}-${timestamp()}-${width}x${height}-${fps}fps`),
          [...sessions.values()].map((s) => s.out.base),
        );
        const out = output(base, format, frames, fps);
        await mkdir(format.extension ? outDir : out.path, { recursive: true });
        const { proc, done } = ffmpeg(encodeArgs(request, format, out));
        // Fails here, rather than on the first frame, if ffmpeg cannot be run.
        await Promise.race([once(proc, "spawn"), done]).catch(async (error) => {
          await remove(out);
          throw error;
        });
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
          format,
          out,
          frameBytes: width * height * 3 * 2,
          received: 0,
          psnr,
          proc,
          done,
        };
        sessions.set(id, s);
        waitForFrames(id, s);
        log(`${path.relative(root, out.path)}: ${format.label}, ${frames} frames`);
        return { id, file: out.path };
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
          await remove(s.out);
          throw error;
        }
        const [bytes, read, code] = await Promise.all([
          sizeOf(s.out.path),
          readBack(s.out),
          codeVersion(root),
        ]);
        const { width, height, fps, render } = s.request;
        const check = checkResult(s.format, s.psnr, s.received, read.frames);
        await writeFile(
          s.out.settings,
          JSON.stringify(
            {
              output: path.basename(s.out.path),
              created: new Date().toISOString(),
              code,
              render,
              format: {
                name: s.format.label,
                width,
                height,
                fps,
                frames: s.received,
                stream: read.stream,
                ...(s.format.extension ? {} : { files: path.basename(s.out.target) }),
              },
              check,
            },
            null,
            2,
          ) + "\n",
        );
        const worst = check.minPsnr === null ? "all identical" : `worst ${check.minPsnr} dB`;
        log(
          `${path.relative(root, s.out.path)}: ${s.received} frames, ${(bytes / 1e6).toFixed(1)} MB, ` +
            `${worst}, check ${check.passed ? "passed" : "FAILED"}`,
        );
        return {
          file: s.out.path,
          settingsFile: s.out.settings,
          format: s.format.label,
          bytes,
          stream: read.stream,
          check,
        };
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
