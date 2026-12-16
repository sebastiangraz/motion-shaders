import { defaultClientConditions, defineConfig } from "vite";
import { videoExport } from "./vite/videoExport.ts";

export default defineConfig({
  // Dev only: the video export's ffmpeg endpoints (src/export).
  plugins: [videoExport({ dir: "exports" })],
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
