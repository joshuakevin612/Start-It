import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./design.css";

// No StrictMode: its double-mount would attach every terminal twice in development.
createRoot(document.getElementById("root")!).render(<App />);
