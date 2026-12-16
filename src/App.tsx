// The page: the shader on its canvas and the panel. Kept apart from ./main.tsx, which mounts it,
// so that Fast Refresh can update it in place.
import { Select } from "@grui/core";
import { lazy, Suspense, useMemo, useState, useSyncExternalStore } from "react";
import { Field, Panel, Section } from "./panel.tsx";
import { Shader } from "./Shader.tsx";
import { getShaders, subscribeShaders, type ShaderSettings } from "./shaders/index.ts";

// Dev only, and left out of the build: it needs the dev server's ffmpeg (vite/videoExport.ts).
const ExportSection = import.meta.env.DEV
  ? lazy(() =>
      import("./export/ExportSection.tsx").then((m) => ({
        default: m.ExportSection,
      })),
    )
  : null;

export const App = () => {
  // In dev, an edit to a shader's code gives it a new definition here (see ./shaders/index.ts).
  const shaders = useSyncExternalStore(subscribeShaders, getShaders);
  const [shaderId, setShaderId] = useState(shaders[0].id);
  // Only what has been changed in each shader's settings, kept while another is shown: the rest
  // are its defaults, so that an edit to them in its code, or a new setting, shows at once.
  const [changesById, setChangesById] = useState<Record<string, Partial<ShaderSettings>>>({});

  const shader = shaders.find((s) => s.id === shaderId) ?? shaders[0];
  const changes = changesById[shader.id];
  const settings = useMemo(() => ({ ...shader.defaults, ...changes }), [shader, changes]);
  const onChange = (next: Partial<ShaderSettings>) =>
    setChangesById((all) => ({
      ...all,
      [shader.id]: { ...all[shader.id], ...next },
    }));

  const options = shaders.map(({ id, label }) => ({ value: id, label }));

  return (
    <>
      <Shader shader={shader} settings={settings} />
      <Panel>
        <Section title="Shader">
          <Field label="Style" wide>
            {(id) => (
              <Select
                id={id}
                options={options}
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
