#!/usr/bin/env node
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import ts from "typescript";

const ROOTS = [
	"src",
	"e2e",
	"evals",
	"scripts",
	"vitest.config.ts",
	"playwright.config.ts",
	"wrangler.jsonc",
	"biome.json",
	"tsconfig.json",
	"tsconfig.base.json",
	"tsconfig.tools.json",
	"package.json",
];
const SCRIPT_KINDS = {
	".ts": ts.ScriptKind.TS,
	".mts": ts.ScriptKind.JS,
	".cts": ts.ScriptKind.JS,
	".js": ts.ScriptKind.JS,
	".mjs": ts.ScriptKind.JS,
	".cjs": ts.ScriptKind.JS,
	".json": ts.ScriptKind.JSON,
	".jsonc": ts.ScriptKind.JSON,
};
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", ".wrangler"]);

const KEPT_DIRECTIVES = [
	/^\/\/\s*biome-ignore\b/,
	/^\/\/\s*@ts-expect-error\b/,
	/^\/\/\s*@ts-ignore\b/,
	/^\/\/\/\s*<reference\b/,
	/^\/\/\s*@vitest-environment\b/,
	/^\/\*\*?\s*@vitest-environment\b/,
	/^\/\*\s*(v8|c8) ignore\b/,
	/^\/\*\s*[#@]__PURE__\s*\*\/$/,
];
const CSS_COMMENT_OUTSIDE_STRINGS =
	/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|url\([^)"']*\)|(\/\*[\s\S]*?\*\/)/g;
const MARKUP_COMMENT_OR_SCRIPT =
	/(<script\b[^>]*>)([\s\S]*?)<\/script\s*>|(<!--[\s\S]*?-->)/gi;
const HEREDOC_START = /<<-?\s*(['"]?)\\?([A-Za-z_][A-Za-z0-9_]*)\1/y;

function filesUnder(path) {
	if (!statSync(path).isDirectory()) return [path];
	return readdirSync(path)
		.filter((entry) => !SKIPPED_DIRECTORIES.has(entry))
		.flatMap((entry) => filesUnder(join(path, entry)));
}

function scriptCommentRanges(path, text, kind) {
	const source = ts.createSourceFile(
		path,
		text,
		ts.ScriptTarget.Latest,
		true,
		kind,
	);
	const ranges = new Map();
	const record = (list) => {
		for (const range of list ?? []) {
			const raw = text.slice(range.pos, range.end);
			if (KEPT_DIRECTIVES.some((pattern) => pattern.test(raw))) continue;
			ranges.set(range.pos, { start: range.pos, end: range.end });
		}
	};
	const visit = (node) => {
		record(ts.getLeadingCommentRanges(text, node.getFullStart()));
		record(ts.getTrailingCommentRanges(text, node.getEnd()));
		for (const child of node.getChildren(source)) visit(child);
	};
	visit(source);
	return [...ranges.values()].sort((a, b) => a.start - b.start);
}

function matchRange(match) {
	return { start: match.index, end: match.index + match[0].length };
}

function styleCommentRanges(text) {
	return [...text.matchAll(CSS_COMMENT_OUTSIDE_STRINGS)]
		.filter(([, comment]) => comment !== undefined)
		.map(matchRange);
}

function markupCommentRanges(path, text) {
	return [...text.matchAll(MARKUP_COMMENT_OR_SCRIPT)].flatMap((match) => {
		const [, scriptTag, scriptContent] = match;
		if (scriptTag === undefined) return [matchRange(match)];
		const contentStart = match.index + scriptTag.length;
		return scriptCommentRanges(path, scriptContent, ts.ScriptKind.JS).map(
			({ start, end }) => ({
				start: contentStart + start,
				end: contentStart + end,
			}),
		);
	});
}

function heredocAt(line, index) {
	if (line.startsWith("<<<", index)) return null;
	HEREDOC_START.lastIndex = index;
	const match = HEREDOC_START.exec(line);
	return match ? { terminator: match[2], length: match[0].length } : null;
}

function scanShellLine(line, state) {
	let { quote, arithmeticDepth } = state;
	let commentAt = -1;
	const heredocs = [];
	for (let i = 0; i < line.length; i++) {
		const char = line[i];
		if (quote === "'") {
			if (char === "'") quote = null;
		} else if (char === "\\") {
			i += 1;
		} else if (quote === '"') {
			if (char === '"') quote = null;
		} else if (char === "'" || char === '"') {
			quote = char;
		} else if (line.startsWith("((", i)) {
			arithmeticDepth += 1;
			i += 1;
		} else if (arithmeticDepth > 0 && line.startsWith("))", i)) {
			arithmeticDepth -= 1;
			i += 1;
		} else if (line.startsWith("<<", i)) {
			const heredoc = arithmeticDepth === 0 ? heredocAt(line, i) : null;
			if (heredoc) heredocs.push(heredoc.terminator);
			i += (heredoc?.length ?? 2) - 1;
		} else if (char === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
			commentAt = i;
			break;
		}
	}
	return { commentAt, state: { quote, arithmeticDepth }, heredocs };
}

function shellCommentRanges(text) {
	const ranges = [];
	let offset = 0;
	let state = { quote: null, arithmeticDepth: 0 };
	const pendingHeredocs = [];
	for (const line of text.split("\n")) {
		const lineStart = offset;
		offset += line.length + 1;
		if (pendingHeredocs.length > 0) {
			if (line.replace(/^\t+/, "") === pendingHeredocs[0])
				pendingHeredocs.shift();
			continue;
		}
		if (lineStart === 0 && line.startsWith("#!")) continue;
		const scan = scanShellLine(line, state);
		state = scan.state;
		pendingHeredocs.push(...scan.heredocs);
		if (scan.commentAt !== -1) {
			ranges.push({
				start: lineStart + scan.commentAt,
				end: lineStart + line.length,
			});
		}
	}
	return ranges;
}

function commentRanges(path, text) {
	const extension = extname(path);
	if (extension in SCRIPT_KINDS)
		return scriptCommentRanges(path, text, SCRIPT_KINDS[extension]);
	if (extension === ".sh") return shellCommentRanges(text);
	if (extension === ".css") return styleCommentRanges(text);
	if (extension === ".html") return markupCommentRanges(path, text);
	return [];
}

function stripRanges(text, ranges) {
	let output = text;
	for (const { start, end } of [...ranges].reverse()) {
		let from = start;
		let to = end;
		while (from > 0 && (output[from - 1] === " " || output[from - 1] === "\t"))
			from -= 1;
		const lineStart = from === 0 || output[from - 1] === "\n";
		const lineEnd = to === output.length || output[to] === "\n";
		if (lineStart && lineEnd && to < output.length) to += 1;
		output = output.slice(0, from) + output.slice(to);
	}
	return output;
}

function lineOf(text, offset) {
	return text.slice(0, offset).split("\n").length;
}

const fix = process.argv.includes("--fix");
const explicit = process.argv
	.slice(2)
	.filter((argument) => !argument.startsWith("--"));
const files = (explicit.length > 0 ? explicit : ROOTS).flatMap(filesUnder);

let violations = 0;
for (const path of files) {
	const text = readFileSync(path, "utf8");
	const ranges = commentRanges(path, text);
	if (ranges.length === 0) continue;
	if (fix) {
		writeFileSync(path, stripRanges(text, ranges));
		continue;
	}
	violations += ranges.length;
	for (const range of ranges) {
		console.error(
			`${relative(process.cwd(), path)}:${lineOf(text, range.start)}: comment is not allowed`,
		);
	}
}

if (violations > 0) {
	console.error(
		`\n${violations} comment(s) found. Run \`node scripts/check-no-comments.mjs --fix\` to remove them.`,
	);
	process.exit(1);
}
