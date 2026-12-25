import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appInfo, plist, stableNodePath, swiftTarget } from "../../src/cli/commands/menubar.js";
import { runCli } from "../helpers/cli.js";
import { tempFolder } from "../helpers/temp.js";

describe("aftercheck menubar", () => {
  it("needs --install or --uninstall, not both", async () => {
    const cwd = await tempFolder();
    expect((await runCli(["menubar"], { cwd })).code).toBe(2);
    expect((await runCli(["menubar", "--install", "--uninstall"], { cwd })).code).toBe(2);
    expect((await runCli(["menubar", "--help"], { cwd })).stdout).toContain("one notification on the morning");
  });

  it.runIf(process.platform === "darwin")("never removes an app it didn't make", async () => {
    const home = await tempFolder({ "Applications/Aftercheck.app/Contents/Info.plist": "<string>com.example.other</string>" });
    const run = await runCli(["menubar", "--uninstall"], { cwd: home, env: { HOME: home } });
    expect([run.code, run.stderr]).toEqual([1, expect.stringContaining("isn't aftercheck's, so it was left alone")]);
  });

  it("uses the Node path that survives an upgrade", async () => {
    const base = await tempFolder({ "Cellar/node/26.1.0/bin/node": "", "other/node": "" });
    await mkdir(path.join(base, "bin"));
    await symlink(path.join(base, "Cellar/node/26.1.0/bin/node"), path.join(base, "bin/node"));
    const real = path.join(base, "Cellar/node/26.1.0/bin/node");
    const search = ["relative", path.join(base, "missing"), path.join(base, "other"), path.join(base, "bin")].join(path.delimiter);
    expect(await stableNodePath(real, search)).toBe(path.join(base, "bin/node"));
    expect(await stableNodePath(real, path.join(base, "other"))).toBe(real);
    await writeFile(path.join(base, "other/node"), "changed");
    expect(await stableNodePath(real, undefined)).toBe(real);
  });

  it("is built for the oldest macOS it says it runs on, whatever Xcode would pick", () => {
    expect(swiftTarget("arm64")).toBe(`arm64-apple-macosx${String(appInfo("1.2.3").LSMinimumSystemVersion)}`);
    expect(swiftTarget("x64")).toMatch(/^x86_64-apple-macosx\d+\.0$/);
  });

  it("names the app's icon", () => {
    expect(plist(appInfo("1.2.3"))).toContain("<key>CFBundleIconFile</key><string>icon.icns</string>");
  });

  it("writes property lists with the text escaped", () => {
    expect(plist({ Name: "a & <b>", Items: ["x"], On: true, Inner: { Off: false } })).toContain(
      "<dict><key>Name</key><string>a &amp; &lt;b&gt;</string><key>Items</key><array><string>x</string></array><key>On</key><true/><key>Inner</key><dict><key>Off</key><false/></dict></dict>",
    );
  });
});
