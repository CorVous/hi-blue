import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as esbuild from "esbuild";
import { DIST_DIR, REPO_ROOT } from "./paths.mjs";

const LOCAL_WORKER_BASE_URL = "http://localhost:8787";
const WORKER_BASE_URL = process.env.WORKER_BASE_URL || LOCAL_WORKER_BASE_URL;
const IS_DEV_BUILD = WORKER_BASE_URL === LOCAL_WORKER_BASE_URL;
const ASSETS_DIR = path.join(DIST_DIR, "assets");
const watchMode = process.argv.includes("--watch");

function valueOr(fallback, read) {
	try {
		return read();
	} catch {
		return fallback;
	}
}

function git(args, options) {
	return execSync(`git ${args}`, {
		cwd: REPO_ROOT,
		encoding: "utf8",
		...options,
	}).trim();
}

function releaseVersionFromTag(describeMode) {
	return valueOr(null, () =>
		git(`describe --tags ${describeMode} --match 'v*' HEAD`, {
			stdio: ["ignore", "pipe", "ignore"],
		}).replace(/^v/, ""),
	);
}

const COMMIT_SHA = valueOr("unknown", () => git("rev-parse --short HEAD"));
const COMMIT_TIMESTAMP_MS = valueOr(
	0,
	() => Number.parseInt(git("log -1 --format=%ct HEAD"), 10) * 1000 || 0,
);
const { version: PKG_VERSION = "0.0.0" } = valueOr({}, () =>
	JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")),
);
const RELEASE_VERSION_TAGGED_AT_HEAD = releaseVersionFromTag("--exact-match");
const LATEST_ANCESTOR_RELEASE_VERSION = releaseVersionFromTag("--abbrev=0");

console.log(
	`Building SPA with WORKER_BASE_URL=${WORKER_BASE_URL} COMMIT_SHA=${COMMIT_SHA} COMMIT_TIMESTAMP_MS=${COMMIT_TIMESTAMP_MS} VERSION=${PKG_VERSION} RELEASE_VERSION=${RELEASE_VERSION_TAGGED_AT_HEAD} LATEST_RELEASE_VERSION=${LATEST_ANCESTOR_RELEASE_VERSION}`,
);

async function deleteStaleHashedAssets() {
	const names = await fs.readdir(ASSETS_DIR);
	await Promise.all(
		names.map((name) =>
			fs.rm(path.join(ASSETS_DIR, name), { force: true, recursive: true }),
		),
	);
}

await fs.mkdir(ASSETS_DIR, { recursive: true });
await deleteStaleHashedAssets();

function reportTemplateFailure(...details) {
	console.error("[template-html]", ...details);
	if (!watchMode) process.exitCode = 1;
}

const wireHashedAssetsIntoIndexHtmlPlugin = {
	name: "template-html",
	setup(build) {
		build.onEnd(async (result) => {
			try {
				if (!result.metafile) {
					reportTemplateFailure("missing metafile in build result");
					return;
				}
				const outputNames = Object.keys(result.metafile.outputs).map(
					(outputPath) => path.basename(outputPath),
				);
				const outputEndingWith = (extension) =>
					outputNames.findLast((name) => name.endsWith(extension)) ?? null;
				const jsName = outputEndingWith(".js");
				const cssName = outputEndingWith(".css");
				if (!jsName || !cssName) {
					reportTemplateFailure("could not find hashed entry outputs", {
						jsName,
						cssName,
					});
					return;
				}
				const src = await fs.readFile(
					path.join(REPO_ROOT, "src/spa/index.html"),
					"utf8",
				);
				const html = src
					.replace("./assets/index.css", `./assets/${cssName}`)
					.replace("./assets/index.js", `./assets/${jsName}`);
				await fs.writeFile(path.join(DIST_DIR, "index.html"), html);
			} catch (err) {
				reportTemplateFailure("failed:", err);
			}
		});
	},
};

const ctx = await esbuild.context({
	entryPoints: { index: path.join(REPO_ROOT, "src/spa/main.ts") },
	bundle: true,
	outdir: ASSETS_DIR,
	entryNames: "[name]-[hash]",
	metafile: true,
	format: "esm",
	target: ["es2022"],
	sourcemap: true,
	minify: true,
	loader: { ".css": "css" },
	define: {
		__WORKER_BASE_URL__: JSON.stringify(WORKER_BASE_URL),
		__COMMIT_SHA__: JSON.stringify(COMMIT_SHA),
		__COMMIT_TIMESTAMP_MS__: JSON.stringify(COMMIT_TIMESTAMP_MS),
		__VERSION__: JSON.stringify(PKG_VERSION),
		__RELEASE_VERSION__: JSON.stringify(RELEASE_VERSION_TAGGED_AT_HEAD),
		__LATEST_RELEASE_VERSION__: JSON.stringify(LATEST_ANCESTOR_RELEASE_VERSION),
		__DEV__: JSON.stringify(IS_DEV_BUILD),
	},
	plugins: [wireHashedAssetsIntoIndexHtmlPlugin],
});

if (watchMode) {
	await ctx.watch();
	console.log("watching SPA sources…");
} else {
	await ctx.rebuild();
	await ctx.dispose();
	if (process.exitCode) {
		console.error("Build failed: dist/index.html was not written");
	} else {
		console.log("Build complete: dist/index.html + dist/assets/index.{js,css}");
		generateVersionListPage();
	}
}

function generateVersionListPage() {
	try {
		execSync("node scripts/generate-version-list.mjs", { cwd: REPO_ROOT });
	} catch (error) {
		console.warn("Warning: Failed to generate version list:", error.message);
	}
}
