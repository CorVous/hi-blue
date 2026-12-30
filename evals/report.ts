import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export { errorMessage } from "../src/spa/llm-errors.js";

const REPORTS_ROOT = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../docs/evals",
);

export function writeReport(
	directory: string,
	fileName: string,
	content: string,
): string {
	const outDir = path.join(REPORTS_ROOT, directory);
	fs.mkdirSync(outDir, { recursive: true });
	const reportPath = path.join(outDir, fileName);
	fs.writeFileSync(reportPath, content, "utf-8");
	return reportPath;
}

export function tabIndentedJson(value: unknown): string {
	return `${JSON.stringify(value, null, "\t")}\n`;
}

export function currentIsoDate(): string {
	return new Date().toISOString().slice(0, 10);
}

export function wholePercent(rate: number): string {
	return `${Math.round(rate * 100)}%`;
}
