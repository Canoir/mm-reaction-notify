import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const SRC_DIR = path.join(PLUGIN_ROOT, "src");
const STYLES_DIR = path.join(SRC_DIR, "styles");
const SERVER_DIR = path.join(PLUGIN_ROOT, "server");
const SERVER_DIST = path.join(SERVER_DIR, "dist");
const WEBAPP_DIST = path.join(PLUGIN_ROOT, "webapp", "dist");
const BUNDLE_PATH = path.join(WEBAPP_DIST, "main.js");
const DIST_DIR = path.join(PLUGIN_ROOT, "dist");

const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "plugin.json"), "utf-8"));
const pluginId = manifest.id;
const version = manifest.version;

function resolveGoBinary() {
  const localGo = path.join(process.env.HOME || "", ".local", "opt", "go", "bin", "go");
  if (fs.existsSync(localGo)) {
    return localGo;
  }
  return "go";
}

function stripImportsAndExports(source) {
  return source
    .replace(/^\s*import\s+[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:const|let|var|function|class)\b)/gm, "")
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, "");
}

function parseArchFlag(argv) {
  let arch = "all";
  for (const arg of argv) {
    if (arg.startsWith("--arch=")) {
      arch = arg.slice("--arch=".length).trim().toLowerCase();
    } else if (arg === "--arch") {
      throw new Error("Use --arch=amd64, --arch=arm64, or --arch=all");
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!["amd64", "arm64", "all"].includes(arch)) {
    throw new Error(`Invalid --arch value '${arch}'. Expected amd64, arm64, or all.`);
  }
  return arch;
}

const selectedArch = parseArchFlag(process.argv.slice(2));
const allTargets = [
  { key: "linux-amd64", goos: "linux", goarch: "amd64", out: path.join(SERVER_DIST, "plugin-linux-amd64") },
  { key: "linux-arm64", goos: "linux", goarch: "arm64", out: path.join(SERVER_DIST, "plugin-linux-arm64") },
];
const goTargets = selectedArch === "all"
  ? allTargets
  : allTargets.filter((t) => t.goarch === selectedArch);

// 1. Cross-compile Go server binaries (CGO_ENABLED=0)
const goBin = resolveGoBinary();
fs.mkdirSync(SERVER_DIST, { recursive: true });
for (const target of goTargets) {
  execFileSync(
    goBin,
    ["build", "-trimpath", "-ldflags=-s -w", "-o", target.out, "."],
    {
      cwd: SERVER_DIR,
      env: { ...process.env, CGO_ENABLED: "0", GOOS: target.goos, GOARCH: target.goarch },
      stdio: "inherit",
    },
  );
}

// 2. Bundle webapp CSS + zero-dependency JS modules
const cssText = fs.readFileSync(path.join(STYLES_DIR, "plugin.css"), "utf-8");
const orderedModules = [
  "config.js",
  "preferences.js",
  "emoji.js",
  "api.js",
  "store.js",
  "rhs-panel.js",
  "toast-overlay.js",
  "header-icon.js",
  "index.js",
];
const inlinedParts = orderedModules.map((file) => {
  const raw = fs.readFileSync(path.join(SRC_DIR, file), "utf-8");
  return `// --- ${file} ---\n${stripImportsAndExports(raw)}`;
});

const bundle = `(() => {
"use strict";
const __MMRN_CSS__ = ${JSON.stringify(cssText)};
${inlinedParts.join("\n\n")}
})();
`;

fs.mkdirSync(WEBAPP_DIST, { recursive: true });
fs.writeFileSync(BUNDLE_PATH, bundle, "utf-8");
execFileSync(process.execPath, ["--check", BUNDLE_PATH], { stdio: "inherit" });

// 3. Package Mattermost plugin tarball
fs.mkdirSync(DIST_DIR, { recursive: true });
const stageRoot = fs.mkdtempSync(path.join(DIST_DIR, ".stage-"));
try {
  const stagePluginDir = path.join(stageRoot, pluginId);
  fs.mkdirSync(path.join(stagePluginDir, "server", "dist"), { recursive: true });
  fs.mkdirSync(path.join(stagePluginDir, "webapp", "dist"), { recursive: true });
  fs.mkdirSync(path.join(stagePluginDir, "public"), { recursive: true });
  fs.mkdirSync(path.join(stagePluginDir, "assets"), { recursive: true });

  const stagedManifest = structuredClone(manifest);
  const executables = {};
  for (const target of goTargets) {
    executables[target.key] = `server/dist/${path.basename(target.out)}`;
    fs.copyFileSync(target.out, path.join(stagePluginDir, "server", "dist", path.basename(target.out)));
  }
  stagedManifest.server = { ...(stagedManifest.server || {}), executables };
  fs.writeFileSync(
    path.join(stagePluginDir, "plugin.json"),
    `${JSON.stringify(stagedManifest, null, 2)}\n`,
    "utf-8",
  );
  fs.copyFileSync(BUNDLE_PATH, path.join(stagePluginDir, "webapp", "dist", "main.js"));
  fs.copyFileSync(
    path.join(PLUGIN_ROOT, "public", "app-bar-icon.svg"),
    path.join(stagePluginDir, "public", "app-bar-icon.svg"),
  );
  fs.copyFileSync(
    path.join(PLUGIN_ROOT, "assets", "bot-avatar.png"),
    path.join(stagePluginDir, "assets", "bot-avatar.png"),
  );

  const tarballName = `${pluginId}-${version}.tar.gz`;
  const tarballPath = path.join(DIST_DIR, tarballName);
  execFileSync("tar", ["-czf", tarballPath, "-C", stageRoot, pluginId], { stdio: "inherit" });

  console.log(
    JSON.stringify({
      ok: true,
      pluginId,
      version,
      arch: selectedArch,
      bundleBytes: fs.statSync(BUNDLE_PATH).size,
      binaries: Object.fromEntries(
        goTargets.map((target) => [target.key, fs.statSync(target.out).size]),
      ),
      tarball: tarballPath,
      tarballBytes: fs.statSync(tarballPath).size,
    }),
  );
} finally {
  fs.rmSync(stageRoot, { recursive: true, force: true });
}
