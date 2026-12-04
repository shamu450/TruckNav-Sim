// Runs every checks/*.check.ts against the real app code.
//   npm run check
// Each check is bundled with esbuild (already in node_modules) and run with
// Node's built-in test runner, so nothing extra is installed. Checks that
// need the downloaded ETS2 map data skip themselves when it isn't there.
// A failing check stops `git push` (see checks/pre-push).

import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const only = process.argv[2];
const files = readdirSync(here)
    .filter((f) => f.endsWith(".check.ts"))
    .filter((f) => !only || f.includes(only))
    .sort();

const out = mkdtempSync(join(tmpdir(), "trucknav-checks-"));

/** Swap a module for a fake, only when imported from the given file. */
const fakes = {
    name: "fakes",
    setup(b) {
        b.onResolve({ filter: /composables\/VoiceGuidance$/ }, (args) =>
            args.importer.endsWith("DeliveryWindow.ts")
                ? { path: join(here, "fakes", "voice.ts") }
                : undefined,
        );
    },
};

try {
    const outfiles = [];
    for (const f of files) {
        const outfile = join(out, f.replace(/\.ts$/, ".mjs"));
        await build({
            entryPoints: [join(here, f)],
            bundle: true,
            platform: "node",
            format: "esm",
            outfile,
            alias: { "~": join(root, "app") },
            inject: [join(here, "fakes", "nuxt.ts")],
            plugins: [fakes],
            logLevel: "error",
            banner: {
                js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);",
            },
        });
        outfiles.push(outfile);
    }
    const r = spawnSync(process.execPath, ["--test", ...outfiles], {
        stdio: "inherit",
        cwd: root,
    });
    process.exitCode = r.status ?? 1;
} finally {
    rmSync(out, { recursive: true, force: true });
}
