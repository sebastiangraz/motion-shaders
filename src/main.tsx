import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Shader, SHADER_TUNING } from "./Shader.tsx";
import { Tuning, type Settings } from "./tuning.tsx";

const App = () => {
  const [settings, setSettings] = useState<Settings>({

    color: "#D0FF6B",
    color2: "#001910",
    cycle: 35,
    opacity: 1,
    tuning: SHADER_TUNING,
  });

  return (
    <>
      <Shader
        color={settings.color}
        color2={settings.color2}
        speed={`${settings.cycle}s`}
        opacity={settings.opacity}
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
