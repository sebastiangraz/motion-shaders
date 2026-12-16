import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Shader, SHADER_TUNING } from "./Shader.tsx";
import { Tuning, type Settings } from "./tuning.tsx";

const App = () => {
  const [settings, setSettings] = useState<Settings>({

    color: "#001910",
    color2: "#D0FF6B",
    // The page's background, so the default look is what it was with a transparent one.
    background: "#FAFBE4",
    cycle: 20,
    tuning: SHADER_TUNING,
  });

  return (
    <>
      <Shader
        color={settings.color}
        color2={settings.color2}
        background={settings.background}
        speed={`${settings.cycle}s`}
        tuning={settings.tuning}
      />
      <Tuning
        settings={settings}
        onChange={(changes) => setSettings((s) => ({ ...s, ...changes }))}
        onTune={(changes) =>
          setSettings((s) => ({ ...s, tuning: { ...s.tuning, ...changes } }))
        }
      />
    </>
  );
};

const root = document.createElement("div");
document.body.appendChild(root);
createRoot(root).render(<App />);
