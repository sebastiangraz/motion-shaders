import { defineConfig } from "vite";

export default defineConfig({
  // @grui/core is linked from ../grui, which has its own React: use this project's copy.
  resolve: { dedupe: ["react", "react-dom"] },
});
