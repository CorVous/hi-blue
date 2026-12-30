import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { chromium } from "@playwright/test";

const IN = process.env.PLAYTEST_IN || "/tmp/playtest-in";
const OUT = process.env.PLAYTEST_OUT || "/tmp/playtest-out";
const LOG = process.env.PLAYTEST_LOG || "/tmp/playtest.log";
const RESTORE = process.env.PLAYTEST_RESTORE || "";
const SAVE_DIR = process.env.PLAYTEST_SAVE_DIR || "/tmp/playtest-saves";
const ORIGIN = process.env.PLAYTEST_ORIGIN || "http://127.0.0.1:8787";
const STORAGE_PREFIX = "hi-blue";

for (const fifo of [IN, OUT]) {
	rmSync(fifo, { force: true });
	execFileSync("mkfifo", [fifo]);
}

const log = (msg) => {
	const line = `[${new Date().toISOString()}] ${msg}\n`;
	process.stderr.write(line);
	try {
		appendFileSync(LOG, line);
	} catch {}
};

log("launching chromium");
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
	viewport: { width: 1280, height: 900 },
});
const page = await context.newPage();

page.on("pageerror", (err) => log(`pageerror: ${err.message}`));
page.on("console", (msg) => {
	const t = msg.type();
	if (t === "error" || t === "warn" || t === "log") {
		log(`console.${t}: ${msg.text().slice(0, 500)}`);
	}
});
page.on("requestfailed", (req) =>
	log(
		`requestfailed: ${req.method()} ${req.url()} - ${req.failure()?.errorText ?? "?"}`,
	),
);

async function abort(reason) {
	log(`FATAL: ${reason}`);
	await browser.close();
	process.exit(1);
}

async function pollUntil(isDone, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await isDone()) return;
		await page.waitForTimeout(500);
	}
}

const isEnabled = async (selector) =>
	(await page.locator(selector).getAttribute("disabled")) === null;

const isVisible = (locator) => locator.isVisible().catch(() => false);

const waitForGameView = () =>
	page
		.locator('main[data-view="game"]')
		.waitFor({ state: "attached", timeout: 30_000 });

async function seedLocalStorage(savePath) {
	const save = JSON.parse(readFileSync(savePath, "utf8"));
	const entries = Object.entries(save.localStorage ?? {});
	if (entries.length === 0) {
		throw new Error(`save file ${savePath} holds no localStorage entries`);
	}
	const seedUrl = `${ORIGIN}/__playtest-seed`;
	await page.route(seedUrl, (route) =>
		route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
	);
	await page.goto(seedUrl);
	await page.evaluate((pairs) => {
		localStorage.clear();
		for (const [k, v] of pairs) localStorage.setItem(k, v);
	}, entries);
	await page.unroute(seedUrl);
	log(`restored ${entries.length} localStorage keys from ${savePath}`);
}

async function connectFreshSession() {
	await page.locator("#begin").waitFor({ state: "visible", timeout: 60_000 });
	log("waiting for #begin to be enabled (this can take up to 60s)");
	await pollUntil(() => isEnabled("#begin"), 90_000);
	log("filling password and clicking CONNECT");
	await page.locator("#password").fill("password");
	await page.locator("#begin").click();
}

async function requireRestoredGameView() {
	try {
		await waitForGameView();
	} catch {
		const view = await page.locator("main").getAttribute("data-view");
		if (view === "game") return;
		await abort(
			`restored save did not boot into the game view (landed on "${view}")`,
		);
	}
}

async function abortIfBootstrapFailed() {
	if (await isVisible(page.locator("#bootstrap-recovery"))) {
		const body = await page
			.locator("#bootstrap-recovery-title, #bootstrap-recovery-body")
			.allInnerTexts()
			.catch(() => []);
		log(`bootstrap recovery UI surfaced: ${body.join(" — ")}`);
		await abort("bootstrap failed; restart the daemon to try again");
	}
	if (await isVisible(page.locator("#cap-hit"))) {
		await abort("API budget cap was hit before the room finished generating");
	}
}

async function isGameRouteStable() {
	const promptEnabled = await isEnabled("#prompt");
	const loadState = await page
		.locator("#stage")
		.getAttribute("data-load-state");
	return promptEnabled && loadState === null;
}

const startParams = new URLSearchParams({ skipDialup: "1" });
if (process.env.SPIKE_SEED) startParams.set("seed", process.env.SPIKE_SEED);
if (process.env.SPIKE_ENGAGEMENT_CLAUSES) {
	startParams.set("engagementClauses", process.env.SPIKE_ENGAGEMENT_CLAUSES);
}
const startUrl = `${ORIGIN}/?${startParams}`;

if (RESTORE) await seedLocalStorage(RESTORE);

log(`navigating to ${startUrl}`);
await page.goto(startUrl, { waitUntil: "domcontentloaded" });

if (RESTORE) {
	await requireRestoredGameView();
} else {
	await connectFreshSession();
	await waitForGameView();
}
await page.locator("#composer").waitFor({ state: "visible", timeout: 30_000 });

log("waiting for game route to reach stable state (content packs loading)...");
await pollUntil(async () => {
	if (await isGameRouteStable()) return true;
	await abortIfBootstrapFailed();
	return false;
}, 300_000);
if (!(await isEnabled("#prompt"))) {
	log("WARN: prompt still disabled after 5 min — proceeding anyway");
}
log("game route loaded — daemon ready");

async function readVisibleText(locator) {
	const first = locator.first();
	return (await isVisible(first)) ? (await first.innerText()).trim() : "";
}

async function readPanel(panel) {
	const names = await panel.locator(".panel-name").allInnerTexts();
	return {
		name: names.map((name) => name.trim()).find(Boolean) ?? "",
		budget: await readVisibleText(panel.locator(".panel-budget")),
		transcript: await readVisibleText(panel.locator(".transcript")),
	};
}

async function readSnapshot() {
	const view =
		(await page
			.locator("main")
			.getAttribute("data-view")
			.catch(() => null)) ?? "";
	const visibleText = (selector) => readVisibleText(page.locator(selector));
	const snapshot = {
		view,
		topinfoLeft: await visibleText("#topinfo-left"),
		topinfoRight: await visibleText("#topinfo-right"),
		phase: await visibleText("#phase-banner"),
		composerPrefix: await visibleText("#composer .prompt-target"),
		lockoutErr: await visibleText("#lockout-error"),
		endgame: await visibleText("#endgame"),
		capHit: await visibleText("#cap-hit"),
		recovery: await visibleText("#bootstrap-recovery"),
		panels: [],
	};
	for (const panel of await page.locator("article.ai-panel").all()) {
		snapshot.panels.push(await readPanel(panel));
	}
	return snapshot;
}

const lastSeenTranscripts = new Map();

function takeTranscriptDelta({ name, transcript }) {
	const previous = lastSeenTranscripts.get(name) ?? "";
	lastSeenTranscripts.set(name, transcript);
	return transcript.startsWith(previous)
		? transcript.slice(previous.length)
		: transcript;
}

async function snapshotReply({ full }) {
	const snapshot = await readSnapshot();
	for (const panel of snapshot.panels) {
		const delta = takeTranscriptDelta(panel);
		if (!full) panel.transcript = delta || "(no new messages)";
	}
	return { ok: true, snapshot };
}

async function send(text) {
	const input = page.locator("#prompt");
	await input.click();
	await input.fill("");
	await input.type(text, { delay: 5 });
	await page.locator("#send").click();
}

async function waitForRoundEnd(maxMs) {
	const inFlight = page.locator("#stage[data-round-in-flight]");
	try {
		await inFlight.waitFor({ state: "attached", timeout: 5_000 });
	} catch {
		return;
	}
	await inFlight.waitFor({ state: "detached", timeout: maxMs });
}

async function saveGameState(requestedPath) {
	const storage = await page.evaluate((prefix) => {
		const out = {};
		for (let i = 0; i < localStorage.length; i++) {
			const key = localStorage.key(i);
			if (key?.startsWith(prefix)) out[key] = localStorage.getItem(key);
		}
		return out;
	}, STORAGE_PREFIX);
	const sessionId =
		storage[`${STORAGE_PREFIX}:active-session`] ?? `no-active-${Date.now()}`;
	const keys = Object.keys(storage).length;
	const path = requestedPath ?? `${SAVE_DIR}/${sessionId}.json`;
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(
		path,
		`${JSON.stringify(
			{
				savedAt: new Date().toISOString(),
				sessionId,
				localStorage: storage,
			},
			null,
			2,
		)}\n`,
	);
	log(`saved ${keys} localStorage keys to ${path}`);
	return { savedTo: path, sessionId, keys };
}

async function handle(cmd) {
	switch (cmd.op) {
		case "view":
			return snapshotReply(cmd);
		case "send":
			await send(cmd.text);
			await waitForRoundEnd(cmd.maxMs ?? 90_000);
			return snapshotReply(cmd);
		case "wait":
			await page.waitForTimeout(cmd.ms ?? 1000);
			return snapshotReply(cmd);
		case "snap": {
			const path = cmd.path ?? "/tmp/playtest.png";
			await page.screenshot({ path, fullPage: true });
			return { ok: true, path };
		}
		case "save":
			return { ok: true, ...(await saveGameState(cmd.path)) };
		case "shutdown": {
			const saved = cmd.save === false ? null : await saveGameState(cmd.path);
			setTimeout(async () => {
				await browser.close();
				process.exit(0);
			}, 50);
			return { ok: true, bye: true, ...saved };
		}
		default:
			return { ok: false, error: `unknown op: ${cmd.op}` };
	}
}

async function replyTo(line) {
	if (!line) return { ok: false, error: "empty command" };
	let cmd;
	try {
		cmd = JSON.parse(line);
	} catch {
		return { ok: false, error: "bad json" };
	}
	log(`cmd: ${JSON.stringify(cmd).slice(0, 200)}`);
	try {
		return await handle(cmd);
	} catch (e) {
		return { ok: false, error: String(e?.message ?? e) };
	}
}

log("entering command loop");
while (true) {
	const line = (await readFile(IN, "utf8")).trim();
	await writeFile(OUT, `${JSON.stringify(await replyTo(line))}\n`);
}
