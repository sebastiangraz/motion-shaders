import { Select } from "@grui/core";
import { useState } from "react";
import { Field, NumberField, type Settings } from "../tuning.tsx";
import styles from "../tuning.module.css";
import {
  EXPORT_FORMATS,
  exportVideo,
  type ExportFormat,
  type ExportResult,
} from "./exportVideo.ts";

const SIZES = [
  { value: "1280x720", label: "1280 × 720" },
  { value: "1920x1080", label: "1920 × 1080" },
  { value: "2560x1440", label: "2560 × 1440" },
  { value: "3840x2160", label: "3840 × 2160" },
];

const summary = (r: ExportResult) => {
  const name = r.file.split(/[\\/]/).pop();
  const size = `${(r.bytes / 1e9).toFixed(2)} GB`;
  const { passed, minPsnr, threshold, framesBelow, framesInFile } = r.check;
  const check = !passed
    ? framesInFile !== r.frames
      ? `check FAILED: the output has ${framesInFile} of ${r.frames} frames`
      : threshold === null
        ? `check FAILED: ${framesBelow.length} of ${r.frames} frames changed`
        : `check FAILED: ${framesBelow.length} of ${r.frames} frames below ${threshold} dB`
    : minPsnr === null
      ? `all ${r.frames} frames identical`
      : `all ${r.frames} frames ≥ ${threshold} dB (worst ${minPsnr} dB)`;
  return `${name} · ${r.format} · ${size} · ${check} · ${Math.round(r.seconds)} s`;
};

/** Dev only: renders whole cycles of the current settings and has the dev server encode them. */
export const ExportSection = ({ settings }: { settings: Settings }) => {
  const [format, setFormat] = useState<ExportFormat>("prores");
  const [size, setSize] = useState("1920x1080");
  const [fps, setFps] = useState(60);
  const [cycles, setCycles] = useState(1);
  const [job, setJob] = useState<AbortController | null>(null);
  const [status, setStatus] = useState("");

  const start = async () => {
    const controller = new AbortController();
    setJob(controller);
    setStatus("Starting…");
    const [width, height] = size.split("x").map(Number);
    const started = performance.now();
    try {
      const result = await exportVideo(
        {
          color: settings.color,
          color2: settings.color2,
          background: settings.background,
          speed: `${settings.cycle}s`,
          tuning: settings.tuning,
        },
        {
          format,
          width,
          height,
          fps,
          cycles,
          signal: controller.signal,
          onProgress: (done, total) => {
            const rate = done / ((performance.now() - started) / 1000);
            setStatus(
              done < total
                ? `Frame ${done} of ${total} · ${rate.toFixed(1)} fps`
                : "Finishing…",
            );
          },
        },
      );
      console.info("[export]", result);
      setStatus(summary(result));
    } catch (error) {
      setStatus(
        controller.signal.aborted ? "Cancelled" : `Failed: ${(error as Error).message}`,
      );
      if (!controller.signal.aborted) console.error("[export]", error);
    } finally {
      setJob(null);
    }
  };

  return (
    <section className={styles.section}>
      <h2 className={styles.heading}>Export</h2>
      <Field label="Format" wide>
        {(id) => (
          <Select
            id={id}
            options={EXPORT_FORMATS}
            value={format}
            onValueChange={(value) => setFormat(value as ExportFormat)}
            disabled={job !== null}
          />
        )}
      </Field>
      <Field label="Size" wide>
        {(id) => (
          <Select
            id={id}
            options={SIZES}
            value={size}
            onValueChange={setSize}
            disabled={job !== null}
          />
        )}
      </Field>
      <NumberField label="FPS" value={fps} onChange={setFps} min={1} max={240} step={1} />
      <NumberField
        label="Cycles"
        value={cycles}
        onChange={setCycles}
        min={1}
        max={100}
        step={1}
      />
      <button
        type="button"
        className={styles.button}
        onClick={() => (job ? job.abort() : void start())}
      >
        {job ? "Cancel" : "Export"}
      </button>
      {status && <p className={styles.status}>{status}</p>}
    </section>
  );
};
