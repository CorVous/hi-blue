#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "./paths.mjs";

const RUNNERS = {
	vitest: {
		label: "test:repeat",
		command: ["vitest", "run"],
		defaultIterations: 20,
	},
	playwright: {
		label: "smoke:repeat",
		command: ["playwright", "test"],
		defaultIterations: 10,
	},
};
const EXIT_CODE_INTERRUPTED = 130;

const [runnerName, ...args] = process.argv.slice(2);
const runner = Object.hasOwn(RUNNERS, runnerName) ? RUNNERS[runnerName] : null;
if (!runner) {
	console.error(
		`usage: repeat.mjs <${Object.keys(RUNNERS).join("|")}> [count] [runner args...]`,
	);
	process.exit(1);
}

let iterations = runner.defaultIterations;
let passthrough = args;

if (/^-?\d+$/.test(args[0])) {
	iterations = Number.parseInt(args[0], 10);
	passthrough = args.slice(1);
	if (iterations < 1) {
		console.error(
			`[${runner.label}] count must be at least 1, got ${iterations}`,
		);
		process.exit(1);
	}
}

const command = [...runner.command, ...passthrough];
let iteration = 0;

process.on("SIGINT", () => {
	console.error(
		`[${runner.label}] interrupted on iteration ${iteration}/${iterations}`,
	);
	process.exit(EXIT_CODE_INTERRUPTED);
});

for (iteration = 1; iteration <= iterations; iteration++) {
	console.log(
		`[${runner.label}] iteration ${iteration}/${iterations} — running: ${command.join(" ")}`,
	);

	const result = spawnSync("pnpm", ["exec", ...command], {
		stdio: "inherit",
		cwd: REPO_ROOT,
	});

	if (result.status !== 0) {
		const signal = result.signal ? ` (signal: ${result.signal})` : "";
		console.error(
			`[${runner.label}] FAILED on iteration ${iteration} of ${iterations}${signal}`,
		);
		process.exit(result.status ?? 1);
	}
}

console.log(`[${runner.label}] PASSED ${iterations}/${iterations}`);
process.exit(0);
