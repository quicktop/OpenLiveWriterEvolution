import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const result = await build({
    absWorkingDir: root,
    entryPoints: ["studio.mjs"],
    outfile: "studio.bundle.js",
    bundle: true,
    format: "iife",
    target: "chrome99",
    minify: true,
    legalComments: "none",
    metafile: true,
    banner: { js: "/* See THIRD-PARTY-NOTICES.txt for bundled dependency licenses. */" }
});

const packages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
    const parts = input.replaceAll("\\", "/").split("/");
    const modules = parts.lastIndexOf("node_modules");
    if (modules < 0) continue;
    const packageLength = parts[modules + 1].startsWith("@") ? 2 : 1;
    packages.add(resolve(root, ...parts.slice(0, modules + packageLength + 1)));
}

const notices = [];
for (const directory of packages) {
    const { name, version, license } = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    const files = (await readdir(directory)).filter(name => /^(licen[cs]e|copying|notice)(\..*)?$/i.test(name)).sort();
    if (!files.length) throw new Error(`No license file found for ${name}@${version}`);
    const contents = await Promise.all(files.map(file => readFile(join(directory, file), "utf8")));
    notices.push(`${name}@${version} (${license})\n\n${contents.map(content => content.trimEnd()).join("\n\n")}`);
}

await writeFile(join(root, "THIRD-PARTY-NOTICES.txt"),
    "Licenses of the dependencies included in studio.bundle.js\n\n" +
    notices.sort().join("\n\n-------------------------------------------------------------------------------\n\n") +
    "\n", "utf8");
