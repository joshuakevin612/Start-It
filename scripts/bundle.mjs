// Builds the installer with startit-cli beside the app; plain `tauri build` leaves it out.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";

const run = (command, args) => execFileSync(command, args, { stdio: "inherit", shell: process.platform === "win32" });
const triple = /host: (\S+)/.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1];
const ext = process.platform === "win32" ? ".exe" : "";

run("cargo", ["build", "--release", "-p", "startit-cli"]);
mkdirSync("src-tauri/binaries", { recursive: true });
copyFileSync(`target/release/startit-cli${ext}`, `src-tauri/binaries/startit-cli-${triple}${ext}`);
run("npx", ["tauri", "build", "--config", "src-tauri/tauri.bundle.conf.json"]);
