import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import packageInfo from "../package.json";
import { EXIT_CODES, runCli, type CliRuntime } from "../src/index";

interface RecordedCall {
	url: string;
	method: string;
	body: unknown;
}

function createMockFetch(
	handler: (call: RecordedCall) => Response,
): { fetch: typeof globalThis.fetch; calls: RecordedCall[] } {
	const calls: RecordedCall[] = [];
	const fetchImpl: typeof globalThis.fetch = async (input, init) => {
		const rawBody = typeof init?.body === "string" ? init.body : undefined;
		const call: RecordedCall = {
			url: String(input),
			method: init?.method ?? "GET",
			body: rawBody ? (JSON.parse(rawBody) as unknown) : undefined,
		};
		calls.push(call);
		return handler(call);
	};
	return { fetch: fetchImpl, calls };
}

async function runWithMock(
	tempDir: string,
	argv: string[],
	responseBody: unknown = { success: true },
): Promise<{
	exitCode: number;
	stdout: string;
	stderr: string;
	calls: RecordedCall[];
}> {
	let stdout = "";
	let stderr = "";
	const { fetch, calls } = createMockFetch(
		() =>
			new Response(JSON.stringify(responseBody), {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
	);

	const runtime: CliRuntime = {
		env: { POSTTU_API_KEY: "pt_test_123456" },
		cwd: tempDir,
		homeDir: tempDir,
		configPath: join(tempDir, "config.json"),
		fetch,
		isStdoutTty: false,
		streams: {
			stdout: (text: string): void => {
				stdout += text;
			},
			stderr: (text: string): void => {
				stderr += text;
			},
		},
	};

	const exitCode = await runCli(argv, runtime);
	return { exitCode, stdout, stderr, calls };
}

describe("core resource commands", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "posttu-cli-core-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("sends TikTok music filters, URLs and exact track IDs", async () => {
		const trackId = "7584037896080918529";
		const url = "https://www.tiktok.com/music/test-" + trackId;
		for (const [action, args, fields] of [
			["search", ["--q", "summer", "--offset", "100"], { q: "summer", offset: 100 }],
			["trending", ["--genre", "POP", "--date-range", "7DAY"], { genre: "POP", dateRange: "7DAY" }],
			["resolve-url", ["--url", url], { url }],
			["details", ["--track-id", trackId], { trackId }],
			["videos", ["--track-id", trackId], { trackId }],
		] as const) {
			const cmd = ["tiktok", "music", action, "--channel", "ch_tiktok", ...args, "--json"];
			const result = await runWithMock(tempDir, cmd);
			expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
			expect(result.calls).toHaveLength(1);
			const call = result.calls[0]!;
			expect(new URL(call.url).pathname).toBe("/api/v1/tiktok/music/" + action);
			expect(call.method).toBe("POST");
			expect(call.body).toEqual({channelId: "ch_tiktok", ...fields});
			const dry = await runWithMock(tempDir, [...cmd, "--dry-run"]);
			expect(dry.calls).toHaveLength(0);
			expect(JSON.parse(dry.stdout).body).toEqual(call.body);
		}
	});

	it("lists templates with combined filters and previews the same query offline", async (): Promise<void> => {
		const args = ["automations", "templates", "--platforms", "BLUESKY,MASTODON", "--category", "comment_to_dm", "--triggers", "new_dm,new_comment", "--json"];
		const preview = await runWithMock(tempDir, [...args, "--dry-run"]);
		expect(preview.calls).toHaveLength(0);
		const result = await runWithMock(tempDir, args);
		expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
		const url = new URL(result.calls[0]!.url);
		expect(url.pathname).toBe("/api/v1/automations/templates");
		const query = { platforms: "BLUESKY,MASTODON", category: "comment_to_dm", triggers: "new_dm,new_comment" };
		expect(Object.fromEntries(url.searchParams)).toEqual(query);
		expect(JSON.parse(preview.stdout).query).toEqual(query);
	});

	it("declares 18+ media on the signed upload request", async () => {
		const file = join(tempDir, "photo.jpg");
		writeFileSync(file, "bytes");
		const res = await runWithMock(tempDir, ["media", "upload", file, "--type", "image/jpeg", "--nsfw", "--dry-run", "--json"]);
		expect(res.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(res.calls).toHaveLength(0);
		expect(JSON.parse(res.stdout)).toMatchObject({ body: { meta: { isNsfw: true } } });
	});

	it("reports the package version without making network calls", async () => {
		const res = await runWithMock(tempDir, ["--version"]);
		expect(res.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(res.stdout.trim()).toBe(packageInfo.version);
		expect(res.calls).toHaveLength(0);
	});

	it("supports --dry-run safely on posts create without making network calls", async () => {
		const res = await runWithMock(tempDir, [
			"posts",
			"create",
			"--text",
			"Hello from Posttu CLI!",
			"--channels",
			"chn_1,chn_2",
			"--schedule",
			"2026-12-10T15:00:00.000Z",
			"--media",
			"med_1,med_2",
			"--draft",
			"--dry-run",
			"--json",
		]);

		expect(res.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(res.calls).toHaveLength(0);
		const parsed = JSON.parse(res.stdout) as {
			dryRun: boolean;
			method: string;
			path: string;
			body: {
				isDraft: boolean;
				postDetails: {
					base: { text: string; timestamp: string; media: string[] };
					channels: string[];
				};
			};
		};
		expect(parsed.dryRun).toBe(true);
		expect(parsed.method).toBe("POST");
		expect(parsed.path).toBe("/api/v1/posts/create");
		expect(parsed.body.isDraft).toBe(true);
		expect(parsed.body.postDetails.channels).toEqual(["chn_1", "chn_2"]);
		expect(parsed.body.postDetails.base.media).toEqual(["med_1", "med_2"]);
		expect(parsed.body.postDetails.base.timestamp).toBe("2026-12-10T15:00:00.000Z");
	});

	it("executes posts create, list (with status filter), get, approve, reject, and delete", async () => {
		const created = await runWithMock(
			tempDir,
			[
				"posts",
				"create",
				"--text",
				"Launch post",
				"--channels",
				"chn_tw,chn_li",
				"--now",
				"--json",
			],
			{ data: ["post_1", "post_2"], success: true },
		);
		expect(created.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(created.calls[0]?.url).toBe("https://posttu.com/api/v1/posts/create");
		expect(created.calls[0]?.body).toEqual({
			postDetails: {
				base: { text: "Launch post", shouldPostImmediately: true },
				channels: ["chn_tw", "chn_li"],
			},
			isDraft: false,
		});

		const listed = await runWithMock(
			tempDir,
			["posts", "list", "--status", "SCHEDULED", "--limit", "10", "--json"],
			{
				data: [
					{ id: "p1", postStatus: "SCHEDULED" },
				],
				hasMore: false,
			},
		);
		expect(listed.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(listed.calls[0]?.body).toEqual({ limit: 10, statuses: ["SCHEDULED"] });
		const listedJson = JSON.parse(listed.stdout) as { data: Array<{ id: string }> };
		expect(listedJson.data).toEqual([{ id: "p1", postStatus: "SCHEDULED" }]);

		const fetched = await runWithMock(tempDir, ["posts", "get", "post_abc", "--json"], {
			data: { id: "post_abc" },
		});
		expect(fetched.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(fetched.calls[0]?.url).toBe("https://posttu.com/api/v1/posts/post_abc");

		const approved = await runWithMock(tempDir, [
			"posts",
			"approve",
			"--ids",
			"p1,p2",
			"--mode",
			"SCHEDULE_APPROVED",
			"--json",
		]);
		expect(approved.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(approved.calls[0]?.body).toEqual({
			postIds: ["p1", "p2"],
			scheduleMode: "SCHEDULE_APPROVED",
		});

		const rejected = await runWithMock(tempDir, [
			"posts",
			"reject",
			"--ids",
			"p3",
			"--reason",
			"Needs new thumbnail",
			"--json",
		]);
		expect(rejected.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(rejected.calls[0]?.body).toEqual({
			postIds: ["p3"],
			reason: "Needs new thumbnail",
		});

		const deleted = await runWithMock(tempDir, ["posts", "delete", "post_del", "--json"]);
		expect(deleted.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(deleted.calls[0]?.method).toBe("DELETE");
		expect(deleted.calls[0]?.url).toBe("https://posttu.com/api/v1/posts/post_del");
	});

	it("searches the inbox, previews the same request and rejects invalid filters", async (): Promise<void> => {
		const query = 'keyword:"Product launch" sentiment:negative';
		const args = ["inbox", "search", "--query", query, "--type", "keyword,comment",
			"--channels", "one,two", "--limit", "5", "--offset", "10", "--sort", "asc", "--json"];
		const body = { query, type: ["KEYWORD", "COMMENT"], channelIds: ["one", "two"], limit: 5, offset: 10, sort: "asc" };
		const preview = await runWithMock(tempDir, [...args, "--dry-run"]);
		expect(preview.calls).toHaveLength(0);
		expect(JSON.parse(preview.stdout)).toMatchObject({ body, method: "POST", path: "/api/v1/inbox/search" });
		const result = await runWithMock(tempDir, args, { success: true, data: { items: [], nextOffset: null } });
		expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(result.calls).toEqual([{ method: "POST", url: "https://posttu.com/api/v1/inbox/search", body }]);
		expect(JSON.parse(result.stdout).data.nextOffset).toBeNull();
		for (const invalid of [["--type", "unknown"], ["--offset", "200"], ["--limit", "0"], ["--query", " "]]) {
			const rejected = await runWithMock(tempDir, [...args, ...invalid]);
			expect(rejected.exitCode).toBe(EXIT_CODES.USAGE);
			expect(rejected.calls).toHaveLength(0);
		}
	});

	it("handles calendar, inbox, listening, and workflows commands", async () => {
		const cal = await runWithMock(tempDir, [
			"calendar",
			"list",
			"--start",
			"2026-12-01T00:00:00Z",
			"--end",
			"2026-12-31T23:59:59Z",
			"--json",
		]);
		expect(cal.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(cal.calls[0]?.url).toBe("https://posttu.com/api/v1/calendar");
		expect(cal.calls[0]?.body).toEqual({
			from: "2026-12-01T00:00:00Z",
			to: "2026-12-31T23:59:59Z",
		});

		const inboxList = await runWithMock(tempDir, [
			"inbox",
			"list",
			"--limit",
			"25",
			"--unread",
			"--json",
		]);
		expect(inboxList.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(inboxList.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/inbox?limit=25&isRead=false",
		);

		const reply = await runWithMock(tempDir, [
			"inbox",
			"reply",
			"--item",
			"inb_42",
			"--channel",
			"ch_ig_1",
			"--platform",
			"instagram",
			"--text",
			"Thanks for reaching out!",
			"--json",
		]);
		expect(reply.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(reply.calls[0]?.url).toBe("https://posttu.com/api/v1/inbox/send-comment");
		expect(reply.calls[0]?.body).toEqual({
			platform: "INSTAGRAM",
			channelId: "ch_ig_1",
			inboxItemId: "inb_42",
			isReply: true,
			messageData: { message: "Thanks for reaching out!" },
		});

		const dm = await runWithMock(tempDir, [
			"inbox",
			"dm",
			"--channel",
			"ch_instagram_1",
			"--to",
			"chat_777",
			"--text",
			"Hey there!",
			"--json",
		]);
		expect(dm.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(dm.calls[0]?.url).toBe("https://posttu.com/api/v1/inbox/send-message");
		expect(dm.calls[0]?.body).toEqual({
			platform: "INSTAGRAM",
			channelId: "ch_instagram_1",
			chatId: "chat_777",
			messageData: { message: "Hey there!" },
		});

		const kwAdd = await runWithMock(tempDir, [
			"listening",
			"add",
			"--keyword",
			"posttu",
			"--platforms",
			"twitter,reddit",
			"--negative",
			"jobs,hiring",
			"--json",
		]);
		expect(kwAdd.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(kwAdd.calls[0]?.url).toBe("https://posttu.com/api/v1/inbox/listening/keywords");
		expect(kwAdd.calls[0]?.body).toEqual({
			name: "posttu",
			query: "posttu",
			platforms: ["TWITTER", "REDDIT"],
			negativeKeywords: ["jobs", "hiring"],
		});

		const analytics = await runWithMock(tempDir, [
			"listening",
			"analytics",
			"--days",
			"30",
			"--json",
		]);
		expect(analytics.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(analytics.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/inbox/listening/analytics?days=30",
		);

		for (const status of ["started", "queued"]) {
			const receipt = { success: true, data: { runId: "run_1", status } };
			const accepted = await runWithMock(tempDir, ["workflows", "trigger", "wf_99", "--json"], receipt);
			expect(accepted.exitCode).toBe(EXIT_CODES.SUCCESS);
			expect(JSON.parse(accepted.stdout)).toEqual(receipt);
		}

		const wfTrigger = await runWithMock(tempDir, [
			"workflows",
			"trigger",
			"wf_99",
			"--data",
			'{"event":"new_subscriber","tier":"vip"}',
			"--json",
		]);
		expect(wfTrigger.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(wfTrigger.calls[0]?.url).toBe("https://posttu.com/api/v1/workflow/wf_99/test");
		expect(wfTrigger.calls[0]?.body).toEqual({
			workflowId: "wf_99",
			triggerPayload: { event: "new_subscriber", tier: "vip" },
		});

		const wfRuns = await runWithMock(tempDir, [
			"workflows",
			"runs",
			"wf_99",
			"--status",
			"completed",
			"--limit",
			"5",
			"--json",
		]);
		expect(wfRuns.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(wfRuns.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/workflow/wf_99/runs?limit=5&status=COMPLETED",
		);
	});

	it("checks the requested destination and preserves JSON outcome and status link", async () => {
		const checked = await runWithMock(tempDir, ["posts", "get", "p2", "--wait", "--timeout", "1000", "--json"], {
			data: { posts: [
				{ id: "p1", publishing: { phase: "published" } },
				{ id: "p2", publishing: { phase: "handed_off", nextAction: "finish_in_app" } },
			] },
		});
		expect(checked.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(JSON.parse(checked.stdout)).toMatchObject({ id: "p2", outcome: "stopped", statusUrl: "https://posttu.com/api/v1/posts/p2" });
		expect(checked.calls).toHaveLength(1);
	});

	it("sends one create and checks every returned ID without replaying writes", async () => {
		const run = await runWithMock(tempDir, ["posts", "create", "--channels", "x,y", "--text", "demo", "--now", "--wait", "--json"], {
			success: true, data: ["p1", "p2"],
		});
		expect(run.exitCode).toBe(0);
		expect(run.calls.map((c) => c.method)).toEqual(["POST", "GET", "GET"]);
		expect(JSON.parse(run.stdout).results.map((item: { outcome: string }) => item.outcome)).toEqual(["unconfirmed", "unconfirmed"]);
	});

	it("passes reconciliation filters through and previews guarded changes offline", async () => {
		const since = "2030-01-01T10:00:00Z";
		const list = await runWithMock(tempDir, ["posts", "list", "--phase", "delayed", "--ids", "p1,p2", "--updated-since", since, "--json"]);
		expect(list.calls[0]?.body).toEqual({ phase: "delayed", ids: ["p1", "p2"], updatedSince: since });
		const review = await runWithMock(tempDir, ["posts", "draft", "p1", "--confirmed-not-published", "--revision", "7", "--dry-run", "--json"]);
		expect(review.calls).toHaveLength(0);
		expect(JSON.parse(review.stdout).body).toEqual({ postId: "p1", isMultiPost: false, expectedRevision: 7, confirmedNotPublished: true });
		const stale = await runWithMock(tempDir, ["posts", "draft", "p1", "--confirmed-not-published", "--json"]);
		expect(stale.exitCode).not.toBe(0);
		expect(stale.calls).toHaveLength(0);
		const stop = await runWithMock(tempDir, ["posts", "draft", "p1", "--revision", "0", "--dry-run", "--json"]);
		expect(stop.calls).toHaveLength(0);
		expect(JSON.parse(stop.stdout).body).toEqual({ postId:"p1", isMultiPost:false, expectedRevision:0 });
		const preview = await runWithMock(tempDir, ["posts", "create", "--channels", "x", "--text", "demo", "--wait", "--deadline", since, "--idempotency-key", "intent-1", "--dry-run", "--json"]);
		expect(preview.calls).toHaveLength(0);
		expect(JSON.parse(preview.stdout)).toMatchObject({ headers: { "Idempotency-Key": "intent-1" }, body:{ postDetails:{ base:{ publishDeadline: since } } } });
	});

	it("explicitly sends shouldPostImmediately: false for --schedule and rejects conflicting --now flags", async () => {
		const scheduled = await runWithMock(tempDir, [
			"posts",
			"create",
			"--text",
			"Scheduled launch",
			"--channels",
			"chn_1",
			"--schedule",
			"2026-12-10T15:00:00.000Z",
			"--json",
		]);

		expect(scheduled.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(scheduled.calls).toHaveLength(1);
		expect(scheduled.calls[0]?.body).toEqual({
			postDetails: {
				base: {
					text: "Scheduled launch",
					timestamp: "2026-12-10T15:00:00.000Z",
					shouldPostImmediately: false,
				},
				channels: ["chn_1"],
			},
			isDraft: false,
		});

		const conflict = await runWithMock(tempDir, [
			"posts",
			"create",
			"--text",
			"Conflicting flags",
			"--channels",
			"chn_1",
			"--now",
			"--schedule",
			"2026-12-10T15:00:00.000Z",
			"--json",
		]);
		expect(conflict.exitCode).toBe(EXIT_CODES.USAGE);
		expect(conflict.calls).toHaveLength(0);
	});

	it("accepts --offset 0 on inbox list and rejects negative --tolerance on webhooks verify", async () => {
		const inboxZero = await runWithMock(tempDir, [
			"inbox",
			"list",
			"--limit",
			"10",
			"--offset",
			"0",
			"--json",
		]);
		expect(inboxZero.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(inboxZero.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/inbox?limit=10&offset=0",
		);

		const badTol = await runWithMock(tempDir, [
			"webhooks",
			"verify",
			"--secret",
			"whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
			"--id",
			"msg_1",
			"--timestamp",
			"1700000000",
			"--signature",
			"v1,abc",
			"--payload",
			"{}",
			"--tolerance",
			"-5",
			"--json",
		]);
		expect(badTol.exitCode).toBe(EXIT_CODES.USAGE);
	});
});
