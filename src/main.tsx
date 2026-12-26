import { createRoot } from "react-dom/client";
import App from "./App";
import "@fontsource-variable/host-grotesk/wght.css";
import "./styles.css";
import "./app.css";

// No StrictMode: its double-mount would attach every terminal twice in development.
createRoot(document.getElementById("root")!).render(<App />);
