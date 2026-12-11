import { createRoot } from "react-dom/client";
import App from "./App";
import "@fontsource/pixelify-sans/500.css";
import "@fontsource/pixelify-sans/700.css";
import "./styles.css";
import "./design.css";
import "./starry.css";
import { initFx } from "./fx";

initFx();

// No StrictMode: its double-mount would attach every terminal twice in development.
createRoot(document.getElementById("root")!).render(<App />);
