import { Select } from "@grui/core";
import { lazy, Suspense, useState } from "react";
import { createRoot } from "react-dom/client";
import { Field, Panel, Section } from "./panel.tsx";
import { Shader } from "./Shader.tsx";
import { SHADERS, type ShaderSettings } from "./shaders/index.ts";

// Dev only, and left out of the build: it needs the dev server's ffmpeg (vite/videoExport.ts).
const ExportSection = import.meta.env.DEV
  ? lazy(() =>
      import("./export/ExportSection.tsx").then((m) => ({
        default: m.ExportSection,
      })),
    )
  : null;

const SHADER_OPTIONS = SHADERS.map(({ id, label }) => ({ value: id, label }));

const App = () => {
  const [shaderId, setShaderId] = useState(SHADERS[0].id);
  // Each shader's own settings, kept while another is shown.
  const [settingsById, setSettingsById] = useState<Record<string, ShaderSettings>>(
    () => Object.fromEntries(SHADERS.map((s) => [s.id, s.defaults])),
  );

  const shader = SHADERS.find((s) => s.id === shaderId) ?? SHADERS[0];
  const settings = settingsById[shader.id];
  const onChange = (changes: Partial<ShaderSettings>) =>
    setSettingsById((all) => ({
      ...all,
      [shader.id]: { ...all[shader.id], ...changes },
    }));

  return (
    <>
      <Shader shader={shader} settings={settings} />
      <Panel>
        <Section title="Shader">
          <Field label="Style" wide>
            {(id) => (
              <Select
                id={id}
                options={SHADER_OPTIONS}
                value={shader.id}
                onValueChange={setShaderId}
              />
            )}
          </Field>
        </Section>
        <shader.Controls settings={settings} onChange={onChange} />
        {ExportSection && (
          <Suspense>
            <ExportSection shader={shader} settings={settings} />
          </Suspense>
        )}
      </Panel>
    </>
  );
};

const root = document.createElement("div");
document.body.appendChild(root);
createRoot(root).render(<App />);
