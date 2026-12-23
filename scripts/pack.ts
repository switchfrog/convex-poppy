import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const archive = resolve(
  execFileSync("npm", ["pack", "--ignore-scripts", "--silent"], { encoding: "utf8" }).trim(),
);
const cwd = mkdtempSync(join(tmpdir(), "convex-poppy-consumer-"));
try {
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { cwd, stdio: "inherit" });
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
  copyFileSync("consumer/smoke.ts", join(cwd, "smoke.ts"));
  copyFileSync("tests/support/router.ts", join(cwd, "router.ts"));
  run(
    "npm",
    "install",
    "--ignore-scripts",
    "--no-save",
    "--no-audit",
    "convex@1.52.0",
    "@types/node@26.6.12",
    "@convex-dev/auth@0.0.100",
    "@convex-dev/better-auth@0.13.1",
    "better-auth@1.7.25",
    "publint@0.3.25",
    "@arethetypeswrong/cli@0.18.6",
    ...(process.env.POPPY_CORE ? [process.env.POPPY_CORE] : []),
    archive,
  );
  run(
    "tsc",
    "--types",
    "node",
    "--strict",
    "--noEmit",
    "--allowImportingTsExtensions",
    "--skipLibCheck",
    "--module",
    "NodeNext",
    "smoke.ts",
  );
  run(process.execPath, "smoke.ts");
  run("node_modules/.bin/publint", "--strict", archive);
  run("node_modules/.bin/attw", archive);
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
