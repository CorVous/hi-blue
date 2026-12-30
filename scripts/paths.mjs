import * as path from "node:path";

export const REPO_ROOT = path.resolve(import.meta.dirname, "..");

export const DIST_DIR = path.resolve(
	process.env.SPA_DIST_DIR || path.join(REPO_ROOT, "dist"),
);
