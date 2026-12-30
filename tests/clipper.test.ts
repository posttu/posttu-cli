import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXIT_CODES, runCli, type CliRuntime } from "../src/index";
import { clipperCommands } from "../src/generated/clipper";

const ruleId = "ecc175ea-117b-4a84-a4e3-fc408f136ad9";
const key = "interview-2026-12";
const secret = "test-value-not-for-output";
let dir: string;
type Result = { status: number; stdout: string; stderr: string };
async function run(
	args: string[],
	fetch: typeof globalThis.fetch,
	stdin = "",
	apiKey = secret,
	json = true,
): Promise<Result> {
	let stdout = "";
	let stderr = "";
	const runtime: CliRuntime = {
		cwd: dir, homeDir: dir, configPath: join(dir, "config.json"),
		isStdoutTty: false, env: { POSTTU_API_KEY: apiKey }, fetch,
		streams: {
			stdout: (text): void => { stdout += text; },
			stderr: (text): void => { stderr += text; },
		},
		readStdin: async (): Promise<string> => stdin,
	};
	const status = await runCli(json ? [...args, "--json"] : args, runtime);
	expect(stdout + stderr).not.toContain(secret);
	return { status, stdout, stderr };
}

describe("Clipper CLI", () => {
	beforeEach((): void => { dir = mkdtempSync(join(tmpdir(), "posttu-clipper-")); });
	afterEach((): void => rmSync(dir, { recursive: true, force: true }));

	it("registers the complete action set and builds a read query", async (): Promise<void> => {
		expect(new Set(clipperCommands.map((entry) => entry.command)).size).toBe(47);
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
			Response.json({ success: true, data: { items: [], nextCursor: null } }),
		);
		const res = await run(["clipper", "list-projects", "--status", "ready", "--limit", "5"], fetch);
		expect(res.status).toBe(0);
		expect(JSON.parse(res.stdout)).toEqual({ success: true, data: { items: [], nextCursor: null } });
		const [url, init] = fetch.mock.calls[0]!;
		const params = new URL(String(url)).searchParams;
		expect(Object.fromEntries(params)).toEqual({ status: "ready", limit: "5" });
		expect(init?.body).toBeUndefined();
	});

	it("checks inputs offline using typed flags, files, JSON or stdin", async (): Promise<void> => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		const input = { action: "start", mediaId: "media_interview", requestApproval: true, options: { mode: "both" } };
		const text = JSON.stringify(input);
		writeFileSync(join(dir, "episode.json"), text);
		for (const flags of [
			["--action", "start", "--media-id", "media_interview", "--options", '{"mode":"both"}', "--request-approval"],
			["--file", "episode.json"], ["--body", text], ["--body", "@episode.json"], ["--stdin"], ["--body", "-"],
		]) {
			const res = await run(["clipper", "estimate", ...flags, "--dry-run"], fetch, text, "");
			expect(res.status, res.stderr).toBe(0);
			expect(JSON.parse(res.stdout)).toMatchObject({ method: "POST", path: "/api/v1/clipper/estimates", body: input, dryRun: true });
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it("sends the current rule version and one idempotency key without printing either credential", async (): Promise<void> => {
		const data = {
			ruleId, name: "Interviews", channelIds: ["studio"], thresholdSeconds: 300, comparison: "over",
			perRunCredits: 25, monthlyCredits: 100, mode: "both", status: "paused", version: 8, reviewPath: "/dashboard/workflows/" + ruleId,
		};
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ success: true, data }));
		const args = ["clipper", "pause-rule", ruleId, "--rule-version", "7", "--confirm", "PAUSE", "--idempotency-key", key];
		const dry = await run([...args, "--dry-run"], fetch);
		expect(dry.stdout).not.toContain(key);
		expect(JSON.parse(dry.stdout).headers).toEqual({ "Idempotency-Key": "[provided]" });
		const result = await run(args, fetch);
		expect(result.status).toBe(0);
		expect(JSON.parse(result.stdout).data.version).toBe(8);
		expect(fetch).toHaveBeenCalledExactlyOnceWith(`https://posttu.com/api/v1/clipper/rules/${ruleId}/pause`, expect.objectContaining({
			method: "POST", body: JSON.stringify({ version: 7, confirm: "PAUSE" }),
			headers: expect.objectContaining({ "Idempotency-Key": key, Authorization: "Bearer " + secret }),
		}));
	});

	it("keeps delete confirmations and read-only POST inputs separate", async (): Promise<void> => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		const remove = await run(["clipper", "delete-webhook", ruleId, "--confirm", "DELETE", "--dry-run"], fetch);
		expect(JSON.parse(remove.stdout)).toMatchObject({ method: "DELETE", body: { confirm: "DELETE" } });
		const read = await run(["clipper", "read-excerpt", "interview", "--cut-id", "opening lines", "--limit", "10", "--dry-run"], fetch);
		const preview = JSON.parse(read.stdout);
		expect(preview.headers).toBeUndefined();
		expect(preview.body).toEqual({ cutId: "opening lines", limit: 10 });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("rejects incomplete and conflicting inputs without a request", async (): Promise<void> => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		for (const flags of [
			["estimate", "--action", "start", "--media-id", "m"],
			["estimate", "--action", "start", "--media-id", "m", "--idempotency-key", "short"],
			["estimate", "--action", "start", "--dry-run"],
			["estimate", "--action", "start", "--media-id", "m", "--project-id", "p", "--dry-run"],
			["estimate", "--action", "start", "--body", '{"action":"start","mediaId":"m"}', "--dry-run"],
			["estimate", "--body", "{}", "--stdin", "--dry-run"],
			["estimate", "--stdin", "--dry-run"],
			["get-project", "..", "--dry-run"],
			["list-sources", "--limit", "30", "--dry-run"],
			["list-projects", "--limit", "1.5", "--dry-run"],
			["edit-project", "p", "--revision", "0", "--dry-run"],
			["search-moments", "--phrase", "topic", "--inbox-item-id", "i", "--conversation-id", "c", "--dry-run"],
			["delete-webhook", ruleId, "--confirm", "SAVE_WEBHOOK", "--dry-run"],
			["update-translation", "p", "--mode", "revise", "--confirm", "SAVE_DRAFT", "--revision", "1", "--job-version", "2", "--fingerprint", "a".repeat(64), "--cut-id", "c", "--dry-run"],
		]) {
			const res = await run(["clipper", ...flags], fetch, JSON.stringify({ unexpected: true }));
			expect(res.status, flags.join(" ")).toBe(EXIT_CODES.USAGE);
			expect(res.stdout).toBe("");
			expect(JSON.parse(res.stderr).ok).toBe(false);
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it("exits with actionable errors for missing grants or interrupted commands", async (): Promise<void> => {
		const fetch = vi.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(Response.json({ success: false, code: "FORBIDDEN", error: "Access denied", recovery: "Check grants." }, { status: 403 }))
			.mockResolvedValueOnce(Response.json({ success: true, data: {} }));
		const denied = await run(["clipper", "list-projects"], fetch);
		expect(denied.status).toBe(EXIT_CODES.AUTH);
		expect(JSON.parse(denied.stderr).error.details.recovery).toBe("Check grants.");
		const incomplete = await run(["clipper", "render-cut", "interview", "--revision", "1", "--cut-id", "clip", "--idempotency-key", key], fetch);
		expect(incomplete.status).toBe(EXIT_CODES.ERROR);
		expect(JSON.parse(incomplete.stderr).error.outcome).toBe("unconfirmed");
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("shows the rate limit wait on a command without retrying the request", async (): Promise<void> => {
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
			success: false, code: "RATE_LIMITED", error: "Slow down.", recovery: "Wait for the interval in Retry-After.",
		}, { status: 429, headers: { "Retry-After": "60" } }));
		const args = ["clipper", "estimate", "--action", "start", "--media-id", "episode", "--idempotency-key", key];
		const res = await run(args, fetch, "", secret, false);
		expect(res.status).toBe(EXIT_CODES.ERROR);
		expect(res.stderr).toContain("Retry after: 60s");
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("exits unconfirmed on an invalid paid receipt and accepts a valid replay", async (): Promise<void> => {
		const estimateId = "3b327e5f-8111-4928-92ed-55bdf78b0724";
		const billing = { estimateId, maxCredits: 12, status: "reserved", chargedCredits: 0 };
		const job = {
			operationId: "op_episode", projectId: "episode", action: "start_clipper", status: "queued",
			inputRevision: null, revision: 0, jobVersion: 1, cutId: null, mediaId: null, targetOperationId: null,
			changes: [], correctionCount: 0, needsRecovery: false, createdAt: "2026-12-21T10:00:00Z",
			updatedAt: "2026-12-21T10:00:00Z", pollAfterSeconds: 5, reviewPath: "/dashboard/clipper?project=episode", billing,
		};
		const args = ["clipper", "start", "--estimate-id", estimateId, "--approval-id", ruleId, "--max-credits", "12", "--idempotency-key", key];
		const fetch = vi.fn<typeof globalThis.fetch>();
		const corrupt = [
			{ operationId: null }, { status: "not-a-status" }, { action: "create_clipper_drafts" },
			{ billing: undefined }, { billing: { ...billing, chargedCredits: 15 } }, { billing: { ...billing, maxCredits: 13 } },
		];
		for (const fields of corrupt) {
			fetch.mockResolvedValueOnce(Response.json({ success: true, data: { ...job, ...fields } }, { status: 202 }));
			const result = await run(args, fetch);
			expect(result.status).toBe(EXIT_CODES.ERROR);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr).error).toMatchObject({
				code: "CLIPPER_INVALID_RESPONSE", outcome: "unconfirmed", retryable: false, message: expect.stringContaining("identical key"),
			});
		}
		fetch.mockResolvedValueOnce(Response.json({ success: true, data: job }, { headers: { "Idempotency-Replayed": "true" } }));
		const replay = await run(args, fetch);
		expect(replay.status, replay.stderr).toBe(EXIT_CODES.SUCCESS);
		expect(JSON.parse(replay.stdout).data).toEqual(job);
		expect(fetch).toHaveBeenCalledTimes(corrupt.length + 1);
	});

	it("keeps Codex TOML and the machine-readable result distinct", async (): Promise<void> => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		const args = ["mcp", "config", "--client", "codex", "--profile", "simple"];
		const bad = await run([...args, "--format", "json"], fetch);
		expect(bad.status).toBe(EXIT_CODES.USAGE);
		expect(bad.stdout).toBe("");
		expect(JSON.parse(bad.stderr).error.message).toContain("--json");
		const codex = await run(args, fetch);
		const legacy = await run(["mcp", "config", "--client", "openclaw", "--profile", "simple", "--format", "toml"], fetch);
		expect(legacy.status).toBe(EXIT_CODES.SUCCESS);
		expect(JSON.parse(legacy.stdout)).toEqual(JSON.parse(codex.stdout));
		expect(JSON.parse(codex.stdout)).toMatchObject({
			client: "codex", targetFile: "~/.codex/config.toml", format: "toml",
			config: { mcp_servers: { posttu: { url: "https://posttu.com/api/v1/mcp/simple" } } },
			rendered: expect.stringContaining("[mcp_servers.posttu]"),
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("prints client-specific config using environment-based keys for both profiles", async (): Promise<void> => {
		const fetch = vi.fn<typeof globalThis.fetch>();
		const openclaw = await run(["mcp", "config", "--client", "openclaw", "--profile", "simple"], fetch);
		expect(JSON.parse(openclaw.stdout).config.mcp.servers.posttu).toEqual({
			url: "https://posttu.com/api/v1/mcp/simple", transport: "streamable-http",
			headers: { Authorization: "Bearer ${POSTTU_API_KEY}" },
		});
		const codex = await run(["mcp", "config", "--client", "codex"], fetch);
		expect(JSON.parse(codex.stdout).rendered).toContain('bearer_token_env_var = "POSTTU_API_KEY"');
		expect(JSON.parse(codex.stdout).format).toBe("toml");
		const bad = await run(["mcp", "config", "--client", "codex", "--profile", "unknown"], fetch);
		expect(bad.status).toBe(EXIT_CODES.USAGE);
		expect(fetch).not.toHaveBeenCalled();
	});
});
