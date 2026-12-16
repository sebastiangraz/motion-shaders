import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";

const root = document.createElement("div");
document.body.appendChild(root);
createRoot(root).render(<App />);
