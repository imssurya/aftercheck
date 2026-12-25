import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { packageVersion } from "../../core/version.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { parseAskAgent } from "./board.js";
import { packageFile } from "./init.js";

const USAGE = `aftercheck menubar --install [--no-login] [--agent <name>] | --uninstall

  A menu bar icon for macOS: how many checks are due, the board in a small panel, and one notification on the morning
  something is due. --install compiles it on your Mac (it needs Apple's command line tools) into ~/Applications, opens
  it, and starts it when you log in.

  --no-login    don't start it at login
  --agent       whom its "Ask" button opens: claude, codex, gemini, antigravity (default: the first of them you have)
  --uninstall   quit it and remove everything --install added

  Not on a Mac? \`aftercheck board\` opens the same list in a browser.`;

const BUNDLE_ID = "io.github.imssurya.aftercheck.menubar";
const EXECUTABLE = "AftercheckBar";
const APP_ICON = "icon.icns";
const OLDEST_MACOS = "13.0";
/** What the app needs to run the board without npm or a network. */
const PACKAGE_FILES = ["package.json", "dist", "board"];
const DEPENDENCIES = ["yaml", "zod"];

/**
 * This Node, by the name that survives an upgrade: Homebrew's /opt/homebrew/bin/node, not the versioned folder it
 * points to, which the next `brew upgrade` deletes.
 */
export async function stableNodePath(execPath: string, searchPath: string | undefined): Promise<string> {
  const real = await realpath(execPath);
  for (const folder of (searchPath ?? "").split(path.delimiter).filter(path.isAbsolute)) {
    const candidate = path.join(folder, "node");
    if ((await realpath(candidate).catch(() => undefined)) === real) return candidate;
  }
  return execPath;
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

type PlistValue = string | boolean | readonly string[] | { [key: string]: PlistValue };

function plistValue(value: PlistValue): string {
  if (typeof value === "string") return `<string>${escapeXml(value)}</string>`;
  if (typeof value === "boolean") return value ? "<true/>" : "<false/>";
  if (Array.isArray(value)) return `<array>${value.map(plistValue).join("")}</array>`;
  return `<dict>${Object.entries(value).map(([key, item]) => `<key>${escapeXml(key)}</key>${plistValue(item)}`).join("")}</dict>`;
}

export function plist(value: { [key: string]: PlistValue }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${plistValue(value)}</plist>\n`;
}

interface Places {
  app: string;
  /** The launchd file that opens the app at login. */
  agent: string;
}

function placesIn(home: string): Places {
  return {
    app: path.join(home, "Applications", "Aftercheck.app"),
    agent: path.join(home, "Library", "LaunchAgents", `${BUNDLE_ID}.plist`),
  };
}

function run(command: string, args: readonly string[]): { ok: boolean; output: string } {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

function mustRun(what: string, command: string, args: readonly string[]): void {
  const { ok, output } = run(command, args);
  if (!ok) throw new Error(`${what} failed:\n${output.split("\n").slice(0, 15).join("\n")}`);
}

/** Copies this version of aftercheck into the app, because npx can clear its own copy at any time. */
async function copyPackage(target: string): Promise<void> {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  for (const name of PACKAGE_FILES) await cp(path.join(root, name), path.join(target, name), { recursive: true });
  const { resolve } = createRequire(import.meta.url);
  for (const name of DEPENDENCIES) {
    await cp(path.dirname(resolve(`${name}/package.json`)), path.join(target, "node_modules", name), { recursive: true, dereference: true });
  }
}

/** The app's icon at every size macOS asks for, from one picture. sips and iconutil come with macOS. */
async function writeAppIcon(picture: string, target: string): Promise<void> {
  const folder = await mkdtemp(path.join(tmpdir(), "aftercheck-icon-"));
  const iconset = path.join(folder, "icon.iconset");
  try {
    await mkdir(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const pixels = String(size * scale);
        const file = path.join(iconset, `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`);
        mustRun("Making the app's icon", "sips", ["-z", pixels, pixels, picture, "--out", file]);
      }
    }
    mustRun("Making the app's icon", "iconutil", ["--convert", "icns", "--output", target, iconset]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function appInfo(version: string): { [key: string]: PlistValue } {
  return {
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleName: "aftercheck",
    CFBundleDisplayName: "aftercheck",
    CFBundleExecutable: EXECUTABLE,
    CFBundleIconFile: APP_ICON,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    LSMinimumSystemVersion: OLDEST_MACOS,
    LSUIElement: true,
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
  };
}

/** Without it, swiftc picks a macOS by itself. An older Xcode can pick one that's newer than this Mac's, which then won't open the app. */
export function swiftTarget(arch: string): string {
  return `${arch === "x64" ? "x86_64" : arch}-apple-macosx${OLDEST_MACOS}`;
}

interface InstallOptions {
  atLogin: boolean;
  /** Whom the "Ask" button opens, when one was picked. */
  agent?: string;
}

async function buildApp(context: CommandContext, app: string, agent: string | undefined): Promise<void> {
  const contents = path.join(app, "Contents");
  const resources = path.join(contents, "Resources");
  const executable = path.join(contents, "MacOS", EXECUTABLE);
  await mkdir(path.dirname(executable), { recursive: true });
  await mkdir(resources, { recursive: true });
  const menubar = fileURLToPath(new URL("../../../menubar/", import.meta.url));
  await writeFile(path.join(contents, "Info.plist"), plist(appInfo(packageVersion())));
  await writeAppIcon(path.join(menubar, "app-icon.png"), path.join(resources, APP_ICON));
  await cp(path.join(menubar, "icon.svg"), path.join(resources, "icon.svg"));
  const home = context.io.env.AFTERCHECK_HOME;
  const config = { node: await stableNodePath(process.execPath, context.io.env.PATH), home: home && path.resolve(home), agent };
  await writeFile(path.join(resources, "config.json"), JSON.stringify(config)); // Leaves out what isn't set.
  await copyPackage(path.join(resources, "aftercheck"));
  const source = path.join(path.dirname(app), "AftercheckBar.swift");
  await writeFile(source, await packageFile("menubar/AftercheckBar.swift"));
  mustRun("Compiling the app", "xcrun", ["swiftc", "-O", "-swift-version", "5", "-target", swiftTarget(process.arch), "-parse-as-library", source, "-o", executable]);
  // Signed for this Mac only. macOS wants a signature before an app may send notifications.
  mustRun("Signing the app", "codesign", ["--force", "--sign", "-", app]);
}

/** An app we made, by its id: never replace or remove someone else's. */
async function isOurs(app: string): Promise<boolean | undefined> {
  try {
    return (await readFile(path.join(app, "Contents", "Info.plist"), "utf8")).includes(`<string>${BUNDLE_ID}</string>`);
  } catch {
    return undefined;
  }
}

async function removeInstalled({ app, agent }: Places): Promise<boolean> {
  const ours = await isOurs(app);
  if (ours === false) throw new Error(`${app} isn't aftercheck's, so it was left alone.`);
  run("launchctl", ["bootout", `gui/${process.getuid?.() ?? ""}/${BUNDLE_ID}`]);
  const executable = path.join(app, "Contents", "MacOS", EXECUTABLE);
  run("pkill", ["-f", `^${executable.replace(/[.[\]{}()*+?^$|\\]/g, String.raw`\$&`)}`]);
  await rm(agent, { force: true });
  await rm(app, { recursive: true, force: true });
  return ours === true;
}

/** Is the menu bar app installed, so that `aftercheck remove` should take it out? */
export function hasMenubarApp(env: CliIo["env"]): boolean {
  return process.platform === "darwin" && env.HOME !== undefined && existsSync(placesIn(env.HOME).app);
}

export async function removeMenubarApp(env: CliIo["env"]): Promise<boolean> {
  const removed = env.HOME !== undefined && (await removeInstalled(placesIn(env.HOME)));
  if (removed) run("defaults", ["delete", BUNDLE_ID]);
  return removed;
}

async function install(context: CommandContext, places: Places, { atLogin, agent }: InstallOptions): Promise<void> {
  if (!run("xcrun", ["--find", "swiftc"]).ok) {
    throw new UsageError(`Apple's command line tools are missing. Install them with: xcode-select --install\nOr open the same list in a browser: ${context.cli} board`);
  }
  context.out("Compiling the menu bar app (about 10 seconds)…");
  const temp = await mkdtemp(path.join(tmpdir(), "aftercheck-menubar-"));
  try {
    const built = path.join(temp, "Aftercheck.app");
    await buildApp(context, built, agent);
    await removeInstalled(places);
    await mkdir(path.dirname(places.app), { recursive: true });
    await cp(built, places.app, { recursive: true });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  if (atLogin) {
    await mkdir(path.dirname(places.agent), { recursive: true });
    // -g opens it without taking the focus.
    await writeFile(places.agent, plist({ Label: BUNDLE_ID, ProgramArguments: ["/usr/bin/open", "-g", places.app], RunAtLoad: true, LimitLoadToSessionType: "Aqua" }));
  }
  mustRun("Opening the app", "open", ["-g", places.app]);
}

export async function menubarCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {
    install: { type: "boolean" },
    uninstall: { type: "boolean" },
    "no-login": { type: "boolean" },
    agent: { type: "string" },
  });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  if (positionals.length > 0 || Boolean(values.install) === Boolean(values.uninstall)) throw new UsageError(USAGE);
  const agent = parseAskAgent(values.agent);
  const context = await createContext(io, values);
  if (process.platform !== "darwin") throw new UsageError(`The menu bar app is for macOS. This opens the same list in a browser: ${context.cli} board`);
  if (!io.env.HOME) throw new UsageError("Your home folder isn't set (HOME).");
  const places = placesIn(io.env.HOME);
  if (values.uninstall) {
    const removed = await removeMenubarApp(io.env);
    context.out(removed ? "Removed the menu bar app. Your follow-ups are untouched." : "The menu bar app isn't installed.");
    return 0;
  }
  const atLogin = !values["no-login"];
  await install(context, places, { atLogin, agent });
  context.out(`${context.style("Installed", "green")} ${relativePath(context, places.app)}. Look for the winking face in your menu bar.`);
  context.out(`macOS asks once whether it may send notifications. Missed it? Right-click the icon.${atLogin ? " It starts by itself when you log in." : ""}`);
  context.out(context.style(`Update it by running this again. Remove it: ${context.cli} menubar --uninstall`, "dim"));
  return 0;
}
