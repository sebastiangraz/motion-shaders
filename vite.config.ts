import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";
import { videoExport } from "./vite/videoExport.ts";

export default defineConfig({
  plugins: [
    // React Fast Refresh: an edited component updates in place, keeping its state. Edits to the
    // shaders are taken by src/shaders/index.ts instead.
    react(),
    // Dev only: the video export's ffmpeg endpoints (src/export).
    videoExport({ dir: "exports" }),
  ],
  resolve: {
    // Build @grui/core from its source, as grUI's own client does, not from its dist.
    conditions: ["@grui/source", ...defaultClientConditions],
    // @grui/core is linked from ../grui, which has its own React: use this project's copy.
    dedupe: ["react", "react-dom"],
  },
  server: {
    watch: { ignored: ["**/exports/**"] },
  },
});
