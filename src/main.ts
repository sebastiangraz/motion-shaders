import { mountShader } from "./shader.ts";
import { mountTuning } from "./tuning.tsx";

// Same colours doticon passes in src/routes/_shell.tsx.
const shader = mountShader(document.body, {
  color: "#1E91AF",
  color2: "#F7ED2C",
});
mountTuning(document.body, shader.tune);
