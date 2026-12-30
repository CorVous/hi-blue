import { execFile } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);

const root = path.resolve(import.meta.dirname, "../..");
const script = path.join(root, "scripts/check-schema-map.mjs");

const SESSION_CONSTANT = "src/spa/persistence/version-constants.ts";
const SESSION_CODEC = "src/spa/persistence/session-codec.ts";
const GAME_SAVE_CONSTANT = "src/save-serializer.ts";
const ARCHIVE_MAP = "src/spa/persistence/archive-map.ts";

const AMBIENT_GIT_POINTER_VARS = [
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_COMMON_DIR",
	"GIT_PREFIX",
	"GIT_CEILING_DIRECTORIES",
	"GIT_NAMESPACE",
] as const;

function envWithoutAmbientGitPointers(
	extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
	for (const key of AMBIENT_GIT_POINTER_VARS) delete env[key];
	return env;
}

type ContentOrAbsent = string | null;

type FileChange = {
	path: string;
	baseline: ContentOrAbsent;
	head: ContentOrAbsent;
};

function writeSide(
	repo: string,
	change: FileChange,
	side: "baseline" | "head",
): void {
	const content = change[side];
	const target = path.join(repo, change.path);
	if (content === null) {
		rmSync(target, { force: true });
		return;
	}
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, content);
}

const FIXTURE_COMMIT_IDENTITY = {
	GIT_AUTHOR_NAME: "T",
	GIT_AUTHOR_EMAIL: "t@example.com",
	GIT_COMMITTER_NAME: "T",
	GIT_COMMITTER_EMAIL: "t@example.com",
};

async function runIsolated(
	command: string,
	args: string[],
	cwd: string,
	extraEnv: Record<string, string> = {},
): Promise<{ status: number; stdout: string; stderr: string }> {
	try {
		const { stdout, stderr } = await execFileAsync(command, args, {
			cwd,
			env: envWithoutAmbientGitPointers({
				...FIXTURE_COMMIT_IDENTITY,
				...extraEnv,
			}),
			encoding: "utf-8",
		});
		return { status: 0, stdout, stderr };
	} catch (error) {
		const failure = error as {
			code?: unknown;
			stdout?: string;
			stderr?: string;
		};
		return {
			status: typeof failure.code === "number" ? failure.code : 1,
			stdout: failure.stdout ?? "",
			stderr: failure.stderr ?? "",
		};
	}
}

async function runScriptWith(
	changes: FileChange[],
	{ withOriginMain = true }: { withOriginMain?: boolean } = {},
): Promise<{ status: number; stderr: string }> {
	const repo = mkdtempSync(path.join(tmpdir(), "schema-map-test-"));
	const inRepo = (args: string[]) => runIsolated("git", args, repo);
	try {
		await inRepo(["init", "-q", "-b", "main"]);

		for (const change of changes) writeSide(repo, change, "baseline");
		await inRepo(["add", "-A"]);
		await inRepo(["commit", "-q", "--no-gpg-sign", "-m", "baseline"]);

		if (withOriginMain) {
			await inRepo(["update-ref", "refs/remotes/origin/main", "HEAD"]);
		}

		await inRepo(["checkout", "-q", "-b", "feature"]);
		for (const change of changes) writeSide(repo, change, "head");
		await inRepo(["add", "-A"]);
		await inRepo(["commit", "-q", "--no-gpg-sign", "-m", "change"]);

		return await runIsolated("node", [script], repo, {
			GITHUB_BASE_REF: "main",
		});
	} finally {
		rmSync(repo, { recursive: true, force: true });
	}
}

function sessionConstant(version: number): string {
	return `export const SESSION_SCHEMA_VERSION = ${version} as const;\n`;
}

function gameSaveConstant(version: number): string {
	return `export const GAME_SAVE_VERSION = ${version} as const;\n`;
}

function archiveMapFile({
	leadingComment = "",
	session = {},
	gameSave = {},
}: {
	leadingComment?: string;
	session?: Record<number, string>;
	gameSave?: Record<number, string>;
}): string {
	const render = (entries: Record<number, string>): string =>
		Object.entries(entries)
			.map(([version, build]) => `\t${version}: ${JSON.stringify(build)},`)
			.join("\n");
	return `${leadingComment}export const SCHEMA_ARCHIVE_MAP: Record<number, string> = {\n${render(
		session,
	)}\n};\n\nexport const GAME_SAVE_ARCHIVE_MAP: Record<number, string> = {\n${render(
		gameSave,
	)}\n};\n`;
}

const GAME_SAVE_MAP_PREDATING_BUMP = { 3: "0.0.2-beta.1" };

const SESSION_BUMP: FileChange = {
	path: SESSION_CONSTANT,
	baseline: sessionConstant(9),
	head: sessionConstant(10),
};

const GAME_SAVE_BUMP: FileChange = {
	path: GAME_SAVE_CONSTANT,
	baseline: gameSaveConstant(4),
	head: gameSaveConstant(5),
};

type ArchiveMapContents = Parameters<typeof archiveMapFile>[0];

function archiveMapChange(
	baseline: ArchiveMapContents,
	head: ArchiveMapContents,
): FileChange {
	return {
		path: ARCHIVE_MAP,
		baseline: archiveMapFile(baseline),
		head: archiveMapFile(head),
	};
}

function sessionMapChange(
	baseline: ArchiveMapContents,
	head: ArchiveMapContents,
): FileChange {
	return archiveMapChange(
		{ gameSave: GAME_SAVE_MAP_PREDATING_BUMP, ...baseline },
		{ gameSave: GAME_SAVE_MAP_PREDATING_BUMP, ...head },
	);
}

function codecGaining(declaration: string): FileChange {
	const baseline = "export function readSealed() {}\n";
	return { path: SESSION_CODEC, baseline, head: `${baseline}${declaration}\n` };
}

describe.concurrent("check-schema-map.mjs", () => {
	it("fails when SESSION_SCHEMA_VERSION bumps without a map entry or migration", async () => {
		const result = await runScriptWith([
			{
				path: SESSION_CODEC,
				baseline: sessionConstant(9),
				head: sessionConstant(10),
			},
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("SESSION_SCHEMA_VERSION changed");
	});

	it("passes when SESSION_SCHEMA_VERSION bumps alongside a SCHEMA_ARCHIVE_MAP change", async () => {
		const result = await runScriptWith([
			{
				path: SESSION_CODEC,
				baseline: `${sessionConstant(9)}export const SCHEMA_ARCHIVE_MAP = {};\n`,
				head: `${sessionConstant(10)}export const SCHEMA_ARCHIVE_MAP = { 9: "0.1.1" };\n`,
			},
		]);
		expect(result.status).toBe(0);
	});

	it("passes when SESSION_SCHEMA_VERSION bumps alongside a new migrateV<n>To function", async () => {
		const result = await runScriptWith([
			{
				path: SESSION_CODEC,
				baseline: sessionConstant(9),
				head: `${sessionConstant(10)}function migrateV9ToV10() {}\n`,
			},
		]);
		expect(result.status).toBe(0);
	});

	it("passes when SESSION_SCHEMA_VERSION is untouched", async () => {
		const result = await runScriptWith([
			{
				path: SESSION_CODEC,
				baseline: `${sessionConstant(9)}const other = 1;\n`,
				head: `${sessionConstant(9)}const other = 2;\n`,
			},
		]);
		expect(result.status).toBe(0);
	});

	it("fails when the only map edit accompanying a bump is a comment naming the map", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			sessionMapChange(
				{},
				{
					leadingComment:
						"// SCHEMA_ARCHIVE_MAP is documented in AGENTS.md; the bump only refreshed this prose.\n",
				},
			),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("SESSION_SCHEMA_VERSION changed (9 -> 10)");
		expect(result.stderr).toContain("superseded schema version 9");
		expect(result.stderr).toContain("SCHEMA_ARCHIVE_MAP has no entry for 9");
	});

	it("passes when the map gains a real entry for the superseded version", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			sessionMapChange(
				{},
				{
					session: { 9: "0.0.2-beta.2" },
				},
			),
		]);
		expect(result.status).toBe(0);
	});

	it("fails when the map only has an entry for some other schema version", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			sessionMapChange(
				{
					session: { 8: "0.0.2-beta.1" },
				},
				{
					session: { 8: "0.0.2-beta.1" },
				},
			),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("SCHEMA_ARCHIVE_MAP has no entry for 9");
	});

	it("fails when the map lists the superseded version without naming a build", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			sessionMapChange(
				{
					session: { 9: "0.0.2-beta.2" },
				},
				{
					session: { 9: "" },
				},
			),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("does not name an archived build");
	});

	it("fails when the new migration starts from a version other than the superseded one", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			codecGaining("function migrateV8ToV9(sealed) { return sealed; }"),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("superseded schema version 9");
	});

	it("passes when the superseded version is covered by a migration in another file", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			codecGaining("function migrateV9ToV10(sealed) { return sealed; }"),
		]);
		expect(result.status).toBe(0);
	});

	it("passes when the migration is declared as a const arrow function", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			codecGaining("export const migrateV9ToV10 = (sealed) => sealed;"),
		]);
		expect(result.status).toBe(0);
	});

	it("fails when the migration name is only called, never declared", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			{
				path: SESSION_CODEC,
				baseline: "export function readSealed() {}\n",
				head: "export function readSealed(sealed) { return migrateV9ToV10(sealed); }\n",
			},
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("superseded schema version 9");
	});

	it.each([
		"src/spa/persistence/__tests__/session-codec.test.ts",
		"src/spa/persistence/migrations.test.ts",
		"e2e/migrations.spec.ts",
	])("ignores a migration declared only in the test file %s", async (testFile) => {
		const result = await runScriptWith([
			SESSION_BUMP,
			{
				path: testFile,
				baseline: null,
				head: "function migrateV9ToV10(sealed) { return sealed; }\n",
			},
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("superseded schema version 9");
	});

	it("fails when GAME_SAVE_VERSION bumps with a map comment as the only map edit", async () => {
		const result = await runScriptWith([
			GAME_SAVE_BUMP,
			archiveMapChange(
				{
					session: { 11: "0.0.2-beta.2" },
					gameSave: GAME_SAVE_MAP_PREDATING_BUMP,
				},
				{
					leadingComment: "// GAME_SAVE_ARCHIVE_MAP is defined below.\n",
					session: { 11: "0.0.2-beta.2" },
					gameSave: GAME_SAVE_MAP_PREDATING_BUMP,
				},
			),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("GAME_SAVE_VERSION changed (4 -> 5)");
		expect(result.stderr).toContain("superseded game-save version 4");
		expect(result.stderr).toContain("GAME_SAVE_ARCHIVE_MAP has no entry for 4");
	});

	it("passes when GAME_SAVE_ARCHIVE_MAP gains a real entry for the superseded version", async () => {
		const result = await runScriptWith([
			GAME_SAVE_BUMP,
			archiveMapChange(
				{
					session: { 11: "0.0.2-beta.2" },
					gameSave: {},
				},
				{
					session: { 11: "0.0.2-beta.2" },
					gameSave: { 4: "0.0.2-beta.2" },
				},
			),
		]);
		expect(result.status).toBe(0);
	});

	it("fails when a GAME_SAVE_VERSION bump adds only a migrate function (no fallback on that axis)", async () => {
		const result = await runScriptWith([
			GAME_SAVE_BUMP,
			codecGaining("function migrateV4ToV5(sealed) { return sealed; }"),
		]);
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("has no migrateV* fallback");
	});

	it("passes when both axes bump and both maps gain entries for the superseded versions", async () => {
		const result = await runScriptWith([
			SESSION_BUMP,
			GAME_SAVE_BUMP,
			archiveMapChange(
				{ session: {}, gameSave: {} },
				{
					session: { 9: "0.0.2-beta.2" },
					gameSave: { 4: "0.0.2-beta.2" },
				},
			),
		]);
		expect(result.status).toBe(0);
	});

	it("passes when neither version constant changes", async () => {
		const result = await runScriptWith([
			{
				path: SESSION_CONSTANT,
				baseline: sessionConstant(9),
				head: sessionConstant(9),
			},
			sessionMapChange(
				{},
				{
					session: { 9: "0.0.2-beta.2" },
				},
			),
		]);
		expect(result.status).toBe(0);
	});

	it("passes when a comment claims a bump but the constant keeps its number", async () => {
		const result = await runScriptWith([
			{
				path: SESSION_CONSTANT,
				baseline:
					"// SESSION_SCHEMA_VERSION is 9 today.\nexport const SESSION_SCHEMA_VERSION = 9 as const;\n",
				head: "// SESSION_SCHEMA_VERSION = 10 once the boundary moves.\nexport const SESSION_SCHEMA_VERSION = 9 as const;\n",
			},
		]);
		expect(result.status).toBe(0);
	});

	it("fails loudly instead of passing when the base revision cannot be resolved", async () => {
		const result = await runScriptWith([SESSION_BUMP], {
			withOriginMain: false,
		});
		expect(result.status).toBe(1);
		expect(result.stderr).toContain(
			"Cannot resolve the base revision origin/main",
		);
	});
});

describe("spawned-git isolation from an ambient GIT_DIR", () => {
	it("keeps caller-supplied variables while still scrubbing git pointers", () => {
		const env = envWithoutAmbientGitPointers({
			GITHUB_BASE_REF: "main",
			GIT_DIR: "/nope",
		});
		expect(env.GITHUB_BASE_REF).toBe("main");
		expect(env.GIT_DIR).toBeUndefined();
	});

	it("resolves the given cwd's repo even when a git hook exports GIT_DIR pointing elsewhere", async () => {
		const repo = mkdtempSync(path.join(tmpdir(), "schema-map-gitdir-"));
		const original = process.env.GIT_DIR;
		try {
			await runIsolated("git", ["init", "-q", "-b", "main"], repo);
			process.env.GIT_DIR = path.join(root, ".git");
			const { stdout } = await runIsolated(
				"git",
				["rev-parse", "--absolute-git-dir"],
				repo,
			);
			expect(realpathSync(stdout.trim())).toBe(
				realpathSync(path.join(repo, ".git")),
			);
		} finally {
			if (original === undefined) {
				delete process.env.GIT_DIR;
			} else {
				process.env.GIT_DIR = original;
			}
			rmSync(repo, { recursive: true, force: true });
		}
	});
});
