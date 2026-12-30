import { execFileSync } from "node:child_process";

const base = process.env.GITHUB_BASE_REF ?? "main";
const baseRef = `origin/${base}`;
const headRef = "HEAD";

const GIT_OUTPUT_MAX_BUFFER_BYTES = 256 * 1024 * 1024;

const SOURCE_FILE = /\.(?:[cm]?[jt]s)$/;
const TEST_FILE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]s$/;
const MAP_ENTRY = /^\s*["'`]?(\d+)["'`]?\s*:\s*([\s\S]*?)\s*$/;
const NAMES_NO_BUILD = /^(?:undefined|null|["'`]["'`])?$/;

const SAVE_FORMAT_AXES = [
	{
		constant: "SESSION_SCHEMA_VERSION",
		map: "SCHEMA_ARCHIVE_MAP",
		allowsMigrationFallback: true,
		describeFailure: (
			from,
			to,
			lacks,
		) => `SESSION_SCHEMA_VERSION changed (${from} -> ${to}) without archive
handling for the superseded schema version ${from}.

  ${lacks}, and HEAD defines no migrateV${from}To... function. Saves sealed at
  schema ${from} would have no route to a released build. Choose one:

  (a) Add an SCHEMA_ARCHIVE_MAP entry in
      src/spa/persistence/archive-map.ts mapping ${from} to the latest
      released version that shipped it.
  (b) Add a migrateV${from}To... function in
      src/spa/persistence/session-codec.ts so old saves migrate in place.

See AGENTS.md for the full schema-bump workflow.`,
	},
	{
		constant: "GAME_SAVE_VERSION",
		map: "GAME_SAVE_ARCHIVE_MAP",
		allowsMigrationFallback: false,
		describeFailure: (
			from,
			to,
			lacks,
		) => `GAME_SAVE_VERSION changed (${from} -> ${to}) without archive handling
for the superseded game-save version ${from}.

  ${lacks}. Add one in src/spa/persistence/archive-map.ts mapping ${from} to
  the latest released version that shipped it, so the version-mismatch can
  link the user to an archived build. This axis has no migrateV* fallback.`,
	},
];

function gitOutputOrEmpty(args) {
	try {
		return execFileSync("git", args, {
			encoding: "utf8",
			maxBuffer: GIT_OUTPUT_MAX_BUFFER_BYTES,
			stdio: ["ignore", "pipe", "pipe"],
		});
	} catch {
		return "";
	}
}

function assertBaseRevisionResolvable() {
	const resolved = gitOutputOrEmpty([
		"rev-parse",
		"--verify",
		"--quiet",
		`${baseRef}^{commit}`,
	]);
	if (resolved !== "") return;
	console.error(
		`Cannot resolve the base revision ${baseRef}.

  This check compares the working revision against the base branch, so the
  base has to be fetched first:

      git fetch origin ${base}

  Set GITHUB_BASE_REF to compare against a different base branch.`,
	);
	process.exit(1);
}

function sourceFilesContaining(rev, needle) {
	return gitOutputOrEmpty(["grep", "-l", "-I", "-e", needle, rev, "--"])
		.split("\n")
		.map((line) => line.slice(line.indexOf(":") + 1).trim())
		.filter((path) => SOURCE_FILE.test(path))
		.map((path) => ({
			path,
			text: gitOutputOrEmpty(["show", `${rev}:${path}`]),
		}));
}

function declaredVersions(rev, constant) {
	const declaration = new RegExp(
		`(?:^|\\n)[ \\t]*(?:export\\s+)?const\\s+${constant}\\b[^=\\n]*=\\s*(\\d+)`,
	);
	const versions = sourceFilesContaining(rev, constant).flatMap(({ text }) => {
		const match = declaration.exec(text);
		return match ? [Number(match[1])] : [];
	});
	return [...new Set(versions)];
}

function isQuote(char) {
	return char === '"' || char === "'" || char === "`";
}

function closingQuoteIndex(text, openQuoteIndex) {
	let i = openQuoteIndex + 1;
	while (i < text.length && text[i] !== text[openQuoteIndex]) {
		i += text[i] === "\\" ? 2 : 1;
	}
	return i;
}

function readObjectLiteralBody(text, openBraceIndex) {
	let depth = 0;
	for (let i = openBraceIndex; i < text.length; i++) {
		const char = text[i];
		if (isQuote(char)) {
			i = closingQuoteIndex(text, i);
		} else if (text.startsWith("//", i)) {
			const end = text.indexOf("\n", i);
			i = end === -1 ? text.length : end;
		} else if (text.startsWith("/*", i)) {
			const end = text.indexOf("*/", i + 2);
			i = end === -1 ? text.length : end + 1;
		} else if (char === "{") {
			depth++;
		} else if (char === "}") {
			depth--;
			if (depth === 0) return text.slice(openBraceIndex + 1, i);
		}
	}
	return "";
}

function splitOnTopLevelCommas(body) {
	const parts = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < body.length; i++) {
		const char = body[i];
		if (isQuote(char)) {
			i = closingQuoteIndex(body, i);
		} else if ("{[(".includes(char)) {
			depth++;
		} else if ("}])".includes(char)) {
			depth--;
		} else if (char === "," && depth === 0) {
			parts.push(body.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(body.slice(start));
	return parts;
}

function readArchiveMap(mapName) {
	const routed = new Set();
	const blank = new Set();
	const declaration = new RegExp(
		`(?:^|\\n)[ \\t]*(?:export\\s+)?(?:const\\s+)?${mapName}\\b\\s*(?::[^=\\n]*)?=\\s*\\{`,
		"g",
	);
	for (const { text } of sourceFilesContaining(headRef, mapName)) {
		for (const match of text.matchAll(declaration)) {
			const openBraceIndex = match.index + match[0].length - 1;
			const body = readObjectLiteralBody(text, openBraceIndex);
			for (const entry of splitOnTopLevelCommas(body)) {
				const parsed = MAP_ENTRY.exec(entry);
				if (parsed === null) continue;
				const [, version, build] = parsed;
				(NAMES_NO_BUILD.test(build) ? blank : routed).add(Number(version));
			}
		}
	}
	return { routed, blank };
}

function hasMigrationFrom(version) {
	const name = `migrateV${version}To`;
	const definition = new RegExp(
		`(?:^|[^\\w$])(?:function(?:\\s*\\*\\s*|\\s+)|const\\s+)${name}[A-Za-z0-9_]*\\s*[(=:<]`,
	);
	return sourceFilesContaining(headRef, name).some(
		({ path, text }) => !TEST_FILE.test(path) && definition.test(text),
	);
}

function checkAxis({
	constant,
	map: mapName,
	allowsMigrationFallback,
	describeFailure,
}) {
	const current = declaredVersions(headRef, constant).sort((a, b) => a - b);
	const superseded = declaredVersions(baseRef, constant).filter(
		(version) => !current.includes(version),
	);
	if (superseded.length === 0) return;

	const { routed, blank } = readArchiveMap(mapName);
	const missing = superseded.filter(
		(version) =>
			!routed.has(version) &&
			!(allowsMigrationFallback && hasMigrationFrom(version)),
	);
	if (missing.length === 0) return;

	const from = missing.join(", ");
	const to = current.join(", ") || "a new value";
	const lacks = missing
		.map((version) =>
			blank.has(version)
				? `${mapName} has an entry for ${version} that does not name an archived build`
				: `${mapName} has no entry for ${version}`,
		)
		.join("\n  ");
	console.error(describeFailure(from, to, lacks));
	process.exitCode = 1;
}

assertBaseRevisionResolvable();
for (const axis of SAVE_FORMAT_AXES) checkAxis(axis);
