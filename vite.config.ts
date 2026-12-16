import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  resolve: {
    // Build @grui/core from its source, as grUI's own client does, not from its dist.
    conditions: ["@grui/source", ...defaultClientConditions],
    // @grui/core is linked from ../grui, which has its own React: use this project's copy.
    dedupe: ["react", "react-dom"],
  },
});
