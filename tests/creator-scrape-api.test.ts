import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_CODES, runCli, type CliRuntime } from "../src/index";

interface RecordedCall {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
}

async function runWithResponder(
	tempDir: string,
	argv: string[],
	responder: (call: RecordedCall) => Response,
): Promise<{
	exitCode: number;
	stdout: string;
	stderr: string;
	calls: RecordedCall[];
}> {
	let stdout = "";
	let stderr = "";
	const calls: RecordedCall[] = [];

	const fetchImpl: typeof globalThis.fetch = async (input, init) => {
		const rawBody = typeof init?.body === "string" ? init.body : undefined;
		const headers = (init?.headers ?? {}) as Record<string, string>;
		const call: RecordedCall = {
			url: String(input),
			method: init?.method ?? "GET",
			headers,
			body: rawBody ? (JSON.parse(rawBody) as unknown) : undefined,
		};
		calls.push(call);
		return responder(call);
	};

	const runtime: CliRuntime = {
		env: { POSTTU_API_KEY: "pt_creator_key_7890" },
		cwd: tempDir,
		homeDir: tempDir,
		configPath: join(tempDir, "config.json"),
		fetch: fetchImpl,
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

function okJson(payload: unknown): Response {
	return new Response(JSON.stringify(payload), {
		status: 200,
		headers: { "content-type": "application/json" },
	});
}

describe("creator shortcuts, scrapers, raw API, and errors", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "posttu-cli-creator-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it.each([{}, [], { error: "upstream failure" }, { success: true }, 204, 205])(
		"returns a nonzero exit for a missing write acknowledgement %j",
		async (value): Promise<void> => {
			const result = await runWithResponder(
				tempDir,
				[
					"api",
					"POST",
					"/api/v1/twitter/posts/delete",
					"--data",
					'{"channelId":"channel","tweetIds":"101"}',
					"--json",
				],
				() => (typeof value === "number" ? new Response(null, { status: value }) : Response.json(value)),
			);
			expect(result.exitCode).toBe(EXIT_CODES.ERROR);
			expect(result.calls).toHaveLength(1);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr).error).toMatchObject({
				code: "PLATFORM_INVALID_RESPONSE",
				outcome: "unconfirmed",
				retryable: false,
			});
		},
	);

	it("keeps confirmed IDs on stdout and reports storage failures on stderr in raw and typed commands", async (): Promise<void> => {
		for (const args of [
			["api", "POST", "/api/v1/twitter/posts/delete", "--header", "Idempotency-Key:intent-1"],
			["onlyfans", "dm", "--channel", "ch", "--chat", "thread", "--text", "Hello"],
		]) {
			const payload =
				args[0] === "onlyfans"
					? { success: true, status: 200, data: { id: "confirmed" } }
					: { success: true, data: [{ status: 200, data: "101", message: "confirmed" }] };
			for (const json of [false, true]) {
				const result = await runWithResponder(tempDir, json ? [...args, "--json"] : args, () =>
					Response.json(payload, { headers: { "Idempotency-Status": "unconfirmed", "X-Request-Id": "req_a" } }),
				);
				expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
				expect(result.calls).toHaveLength(1);
				expect(result.stdout).toContain("confirmed");
				expect(result.stderr).toMatch(/receipt storage.*do not resubmit/i);
				expect(result.stderr).not.toContain("intent-1");
				if (json) {
					expect(JSON.parse(result.stdout)).toEqual(payload);
					expect(JSON.parse(result.stderr).receipt).toMatchObject({
						status: "unconfirmed",
						requestId: "req_a",
						replayed: false,
					});
				}
			}
		}
	});

	it("preserves original request IDs on replays and separates metadata from opaque post fields", async (): Promise<void> => {
		const payload = {
			success: true,
			id: "123",
			status: 409,
			partial: true,
			code: "UNCONFIRMED",
			error: "post field",
			replayed: false,
		};
		const headers = {
			"Idempotency-Replayed": "true",
			"Idempotency-Original-Request-Id": "req_old",
			"X-Request-Id": "req_now",
		};
		const args = ["api", "POST", "/api/v1/onlyfans/posts/update", "--json"];
		const ok = await runWithResponder(tempDir, args, () => Response.json(payload, { headers }));
		expect(ok.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(JSON.parse(ok.stdout)).toEqual(payload);
		expect(JSON.parse(ok.stderr).receipt).toMatchObject({
			replayed: true,
			originalRequestId: "req_old",
			requestId: "req_now",
		});
		const rejected = await runWithResponder(tempDir, args, () =>
			Response.json({ success: false, partial: true, code: "PARTIAL_WRITE" }, { headers, status: 409 }),
		);
		expect(rejected.exitCode).toBe(EXIT_CODES.ERROR);
		expect(JSON.parse(rejected.stderr).error.receipt).toMatchObject({
			replayed: true,
			originalRequestId: "req_old",
			requestId: "req_now",
		});
	});

	it("routes fan reads and monitor management with typed arguments", async (): Promise<void> => {
		for (const [args, method, path, body] of [
			["fanvue fans-insights --channel ch --creator owner --user fan", "POST", "fanvue/fans/insights", { channelId: "ch", creatorUserUuid: "owner", userUuid: "fan" }],
			["onlyfans fans-blocked --channel ch --offset 0", "POST", "onlyfans/fans/blocked", { channelId: "ch", offset: 0 }],
			["onlyfans fans-restricted --channel ch --limit 5", "POST", "onlyfans/fans/restricted", { channelId: "ch", limit: 5 }],
			["listening get kw", "GET", "inbox/listening/keywords/kw", undefined],
			["listening update kw --pause", "PATCH", "inbox/listening/keywords/kw", { isActive: false }],
			["listening delete kw", "DELETE", "inbox/listening/keywords/kw", undefined],
			["workflows webhook wf", "GET", "workflow/wf/webhook", undefined],
		] as const) {
			const res = await runWithResponder(tempDir, [...args.split(" "), "--json"], (): Response => okJson({ success: true }));
			expect(res.exitCode, res.stderr).toBe(EXIT_CODES.SUCCESS);
			expect(res.calls).toHaveLength(1);
			expect(res.calls[0]).toMatchObject({ method, url: "https://posttu.com/api/v1/" + path, body });
			if (method === "PATCH" || method === "DELETE") {
				const preview = await runWithResponder(tempDir, [...args.split(" "), "--json", "--dry-run"], (): Response => okJson({}));
				expect(preview.calls).toHaveLength(0);
				expect(JSON.parse(preview.stdout)).toMatchObject({ method, dryRun: true });
			}
		}
	});

	const listClips = ["redgifs", "posts", "list", "--channel", "redgifs_abc", "--json"];

	it("lists RedGifs clips with all supported orders and paging options", async (): Promise<void> => {
		const result = { success: true, status: 200, data: { posts: [], nextCursor: "3" } };
		for (const order of ["new", "old", "recent", "best", "trending", "oldest"]) {
			const res = await runWithResponder(
				tempDir,
				[...listClips, "--order", order, "--limit", "5", "--cursor", "2", "--type", "i"],
				(): Response => okJson(result),
			);
			expect(res.exitCode).toBe(EXIT_CODES.SUCCESS);
			expect(res.calls).toHaveLength(1);
			expect(res.calls[0]).toMatchObject({
				url: "https://posttu.com/api/v1/redgifs/posts/list",
				method: "POST",
				body: { channelId: "redgifs_abc", type: "i", order, limit: 5, cursor: "2" },
			});
			expect(JSON.parse(res.stdout)).toEqual(result);
		}
	});

	it("previews RedGifs defaults and rejects malformed options before making requests", async (): Promise<void> => {
		const preview = await runWithResponder(tempDir, [...listClips, "--dry-run"], (): Response => okJson({}));
		expect(preview.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(preview.calls).toHaveLength(0);
		expect(JSON.parse(preview.stdout).body).toEqual({ channelId: "redgifs_abc" });
		for (const flags of [["--order", "bogus"], ["--type", "image"], ["--cursor", "0"], ["--limit", "1.2"], ["--cursor", "9007199254740992"]]) {
			const res = await runWithResponder(tempDir, [...listClips, ...flags], (): Response => okJson({}));
			expect(res.exitCode).toBe(EXIT_CODES.USAGE);
			expect(res.calls).toHaveLength(0);
		}
	});

	it("previews the canonical payload, scopes actions and forwards idempotency",async()=>{
 const input={message:"hello",channelFilters:[{platform:"ONLYFANS",channelId:"ch",list:["vip"]}]};
 const preview=await runWithResponder(tempDir,["broadcasts","create","--data",JSON.stringify(input),"--idempotency-key","key","--dry-run","--json"],()=>okJson({}));
 expect(preview.exitCode).toBe(EXIT_CODES.SUCCESS);
 expect(preview.calls).toHaveLength(0);
 expect(JSON.parse(preview.stdout)).toMatchObject({path:"/api/v1/broadcasts",body:input,headers:{"Idempotency-Key":"key"}});
 const res=await runWithResponder(tempDir,["broadcasts","retry-failed","--id","job","--scope","single","--idempotency-key","unique","--json"],()=>okJson({success:true}));
 expect(res.calls[0]).toMatchObject({url:"https://posttu.com/api/v1/broadcasts/retry-failed",headers:{"Idempotency-Key":"unique"},body:{id:"job",scope:"single"}});
 const invalid=await runWithResponder(tempDir,["broadcasts","cancel","--id","job","--scope","all","--json"],()=>okJson({}));
 expect(invalid.calls).toHaveLength(0);
 expect(invalid.exitCode).toBe(EXIT_CODES.USAGE);
 });
	it("executes OnlyFans broadcast (live + dry-run), me, and dm", async () => {
		const dry = await runWithResponder(
			tempDir,
			[
				"onlyfans",
				"broadcast",
				"--channel",
				"ch_of_1",
				"--text",
				"Weekend VIP drop",
				"--price",
				"19.99",
				"--media",
				"m1,m2",
				"--preview",
				"p1",
				"--lists",
				"fans,vip",
				"--online-only",
				"--dry-run",
				"--json",
			],
			() => okJson({}),
		);
		expect(dry.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(dry.calls).toHaveLength(0);
		expect(JSON.parse(dry.stdout)).toMatchObject({
			dryRun: true,
			method: "POST",
			path: "/api/v1/broadcasts",
			body: {
				channelFilters:[{channelId:"ch_of_1",platform:"ONLYFANS",list:["fans","vip"]}],
     message:"Weekend VIP drop",price:19.99,mediaPreviewIds:["p1"],
     media:["m1","m2","p1"].map(id=>({item:{id,source:"ONLYFANS",sourceChannelId:"ch_of_1"}})),
     onlyfans:{onlineOnly:true},
			},
		});

		const live = await runWithResponder(
			tempDir,
			[
				"onlyfans",
				"broadcast",
				"--channel",
				"ch_of_1",
				"--text",
				"Live drop",
				"--price",
				"15",
				"--lists",
				"fans",
				"--json",
			],
			() => okJson({ success: true, broadcastId: "bc_1" }),
		);
		expect(live.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(live.calls[0]?.url).toBe("https://posttu.com/api/v1/broadcasts");
		expect(live.calls[0]?.body).toEqual({
			channelFilters:[{platform:"ONLYFANS",channelId:"ch_of_1",list:["fans"]}],message:"Live drop",price:15,
		});

		const dm = await runWithResponder(
			tempDir,
			[
				"onlyfans",
				"dm",
				"--channel",
				"ch_of_1",
				"--chat",
				"fan_88",
				"--text",
				"Private clip",
				"--price",
				"25",
				"--locked-text",
				"--json",
			],
			() => okJson({ success: true, status: 200, data: { id: "confirmed" } }),
		);
		expect(dm.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(dm.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/onlyfans/conversations/message/send",
		);
		expect(dm.calls[0]?.body).toEqual({
			channelId: "ch_of_1",
			platform: "ONLYFANS",
			chatId: "fan_88",
			messageData: {
				message: "Private clip",
				price: 25,
				onlyfans: { lockedText: true },
			},
		});
	});

	it("executes Fansly earnings/dm/me and Fanvue broadcast/earnings/me", async () => {
		const fanslyEarnings = await runWithResponder(
			tempDir,
			["fansly", "earnings", "--channel", "ch_fl_1", "--json"],
			() => okJson({ totalEarnings: 4200 }),
		);
		expect(fanslyEarnings.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(fanslyEarnings.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/fansly/earnings/summary",
		);
		expect(fanslyEarnings.calls[0]?.body).toEqual({ channelId: "ch_fl_1" });

		const fanslyDm = await runWithResponder(
			tempDir,
			[
				"fansly",
				"dm",
				"--channel",
				"ch_fl_1",
				"--chat",
				"chat_fl_2",
				"--text",
				"Welcome!",
				"--price",
				"10",
				"--json",
			],
			() => okJson({ success: true, data: { id: "confirmed" } }),
		);
		expect(fanslyDm.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(fanslyDm.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/fansly/conversations/message/send",
		);

		expect(fanslyDm.calls[0]?.body).toMatchObject({
			messageData: { fansly: { lockedText: [{ text: "Welcome!", permissions: [{ price: 10 }] }] } },
		});
		expect(fanslyDm.calls[0]?.body).not.toHaveProperty("messageData.message");
		const invalid = await runWithResponder(tempDir, ["fansly", "dm", "--channel", "ch", "--chat", "chat", "--text", "secret", "--price", "0.99", "--json"], () => okJson({}));
		expect(invalid.exitCode).toBe(EXIT_CODES.USAGE);
		expect(invalid.calls).toHaveLength(0);

		const fanvueBroadcast = await runWithResponder(
			tempDir,
			[
				"fanvue",
				"broadcast",
				"--channel",
				"ch_fv_1",
				"--text",
				"New VIP bundle",
				"--lists","147cafb4-e158-43ca-a557-14c5494192fa",
				"--price",
				"20",
				"--json",
			],
			() => okJson({ queued: true }),
		);
		expect(fanvueBroadcast.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(fanvueBroadcast.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/broadcasts",
		);
		expect(fanvueBroadcast.calls[0]?.body).toEqual({
			channelFilters:[{platform:"FANVUE",channelId:"ch_fv_1",list:["147cafb4-e158-43ca-a557-14c5494192fa"]}],message:"New VIP bundle",
			price: 20,
		});

		const fanvueEarnings = await runWithResponder(
			tempDir,
			["fanvue", "earnings", "--channel", "ch_fv_1", "--json"],
			() => okJson({ net: 1850 }),
		);
		expect(fanvueEarnings.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(fanvueEarnings.calls[0]?.url).toBe("https://posttu.com/api/v1/fanvue/earnings");

		const fanvueSummary = await runWithResponder(
			tempDir,
			["fanvue", "earnings", "--channel", "ch_fv_1", "--creator", "uuid_123", "--json"],
			() => okJson({ total: 1850 }),
		);
		expect(fanvueSummary.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(fanvueSummary.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/fanvue/earnings/summary",
		);
		expect(fanvueSummary.calls[0]?.body).toEqual({
			channelId: "ch_fv_1",
			creatorUserUuid: "uuid_123",
		});
	});

	it("runs public scrapers across platforms with kebab/camel/direct resolution", async () => {
		const tiktok = await runWithResponder(
			tempDir,
			["scrape", "tiktok", "profile", "--param", "handle=posttu", "--json"],
			() => okJson({ handle: "posttu", followers: 12000 }),
		);
		expect(tiktok.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(tiktok.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/scrape/tiktok/profile?handle=posttu",
		);

		const transcript = await runWithResponder(
			tempDir,
			[
				"scrape",
				"youtube",
				"video-transcript",
				"--param",
				"url=https://www.youtube.com/watch?v=abc123",
				"--json",
			],
			() => okJson({ transcript: "hello world" }),
		);
		expect(transcript.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(transcript.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/scrape/youtube/video/transcript?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3Dabc123",
		);

		const listRes = await runWithResponder(tempDir, ["scrape", "list", "--json"], () =>
			okJson({}),
		);
		expect(listRes.exitCode).toBe(EXIT_CODES.SUCCESS);
		const catalog = JSON.parse(listRes.stdout) as Record<string, string[]>;
		expect(catalog.tiktok).toContain("profile");
		expect(catalog.youtube).toContain("video-transcript");
	});

	it("executes raw `posttu api` escape hatch with JSON body, @file, query, and clean error exit codes", async () => {
		const payloadFile = join(tempDir, "broadcast.json");
		writeFileSync(
			payloadFile,
			JSON.stringify({ channelId: "ch_of_1", text: "From file", price: 9 }),
			"utf8",
		);

		const res = await runWithResponder(
			tempDir,
			[
				"api",
				"POST",
				"/api/v1/broadcasts",
				"--data",
				`@${payloadFile}`,
				"--query",
				"mode=async",
				"--header",
				"X-Trace-Id: trace_1",
				"--json",
			],
			() => okJson({ ok: true, id: "raw_1" }),
		);
		expect(res.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(res.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/broadcasts?mode=async",
		);
		expect(res.calls[0]?.headers["X-Trace-Id"]).toBe("trace_1");
		expect(res.calls[0]?.body).toEqual({
			channelId: "ch_of_1",
			text: "From file",
			price: 9,
		});

		const dispatch = await runWithResponder(
			tempDir, ["api", "POST", "/api/v1/posts/create", "--json"],
			() => Response.json({ data: ["p1"], outcomes:[{ id: "p1", accepted: false }] }, {status:502}),
		);
		expect(dispatch.calls).toHaveLength(1);
		expect(dispatch.exitCode).toBe(EXIT_CODES.ERROR);
		expect(JSON.parse(dispatch.stderr).error.details.outcomes).toEqual([{ id:"p1",accepted:false }]);

		const apiErr = await runWithResponder(
			tempDir,
			["api", "GET", "/api/v1/posts/missing", "--json"],
			() =>
				new Response(JSON.stringify({ error: "Post not found", code: "NOT_FOUND" }), {
					status: 404,
					headers: { "content-type": "application/json", "x-request-id": "req_404" },
				}),
		);
		expect(apiErr.exitCode).toBe(EXIT_CODES.ERROR);
		const parsedErr = JSON.parse(apiErr.stderr) as {
			ok: boolean;
			error: { status: number; code: string; requestId: string };
		};
		expect(parsedErr.ok).toBe(false);
		expect(parsedErr.error.status).toBe(404);
		expect(parsedErr.error.code).toBe("NOT_FOUND");
		expect(parsedErr.error.requestId).toBe("req_404");

		const authErr = await runWithResponder(
			tempDir,
			["api", "GET", "/api/v1/posts/secret", "--json"],
			() =>
				new Response(JSON.stringify({ error: "Invalid API key" }), {
					status: 401,
					headers: { "content-type": "application/json" },
				}),
		);
		expect(authErr.exitCode).toBe(EXIT_CODES.AUTH);
	});

	it("keeps platform report filters in the POST body", async (): Promise<void> => {
		const path = "/api/v1/fanvue/earnings";
		const body = { channelId: "ch_example", source: ["tip"], transactionOrderIds: ["order1"] };
		const result = await runWithResponder(
			tempDir, ["api", "POST", path, "--data", JSON.stringify(body), "--json"], () => okJson({ success: true }),
		);
		expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(result.calls).toHaveLength(1);
		expect(result.calls[0]).toMatchObject({ url: "https://posttu.com" + path, method: "POST", body });
	});

	it("sends platform GET query parameters without a body and keeps POST working", async (): Promise<void> => {
		const path = "/api/v1/bluesky/account/me";
		const body = { channelId: "ch+123" };
		const args = ["api", "GET", path, "--query", "channelId=ch+123", "--json"];
		const get = await runWithResponder(tempDir, args, () => okJson({ success: true }));
		expect(get.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(get.calls).toHaveLength(1);
		expect(get.calls[0]).toMatchObject({
			url: "https://posttu.com/api/v1/bluesky/account/me?channelId=ch%2B123",
			method: "GET",
			body: undefined,
		});
		const preview = await runWithResponder(tempDir, [...args, "--dry-run"], () => okJson({}));
		expect(preview.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(preview.calls).toHaveLength(0);
		const post = await runWithResponder(
			tempDir, ["api", "POST", path, "--data", JSON.stringify(body), "--json"], () => okJson({ success: true }),
		);
		expect(post.calls).toHaveLength(1);
		expect(post.calls[0]).toMatchObject({ url: "https://posttu.com" + path, method: "POST", body });
	});

	it("preserves repeated GET keys for server validation and rejects ignored GET bodies", async (): Promise<void> => {
		const args = ["api", "GET", "/api/v1/bluesky/posts", "--json"];
		const duplicate = await runWithResponder(
			tempDir, [...args, "--query", "channelId=one", "--query", "channelId=two"],
			() => Response.json({ error: "Duplicate channelId" }, { status: 400 }),
		);
		expect(duplicate.calls[0]?.url).toBe("https://posttu.com/api/v1/bluesky/posts?channelId=one&channelId=two");
		expect(duplicate.exitCode).toBe(EXIT_CODES.ERROR);
		const invalid = await runWithResponder(tempDir, [...args, "--data", "{}"], () => okJson({}));
		expect(invalid.calls).toHaveLength(0);
		expect(invalid.exitCode).toBe(EXIT_CODES.USAGE);
		expect(invalid.stderr).toContain("--query");
	});

	it("never replays a raw platform mutation on a transient failure", async (): Promise<void> => {
		const result = await runWithResponder(
			tempDir, ["api", "POST", "/api/v1/twitter/posts/delete", "--json"],
			() => Response.json({ msg: "Lost response" }, { status: 502 }),
		);
		expect(result.calls).toHaveLength(1);
		expect(result.exitCode).toBe(EXIT_CODES.ERROR);
		expect(JSON.parse(result.stderr).error).toMatchObject({ message: "Lost response", status: 502 });
	});

	it("retains receipts and respects provider retry instructions on raw API errors", async (): Promise<void> => {
		const result = await runWithResponder(
			tempDir, ["api", "POST", "/api/v1/twitter/posts/delete", "--json"],
			() => Response.json({
				error: "Check the second post", code: "PARTIAL_WRITE", requestId: "req_body",
				outcome: "partial_write", retryable: false, partial: true, data: ["101"],
				details: { action: "check_status" },
			}, { status: 502 }),
		);
		expect(result.calls).toHaveLength(1);
		expect(JSON.parse(result.stderr).error).toMatchObject({
			code: "PARTIAL_WRITE", requestId: "req_body", outcome: "partial_write", retryable: false, partial: true,
			details: { action: "check_status", data: ["101"] },
		});
		const read = await runWithResponder(
			tempDir, ["api", "GET", "/api/v1/bluesky/account/me", "--query", "channelId=ch_1", "--json"],
			() => Response.json({ error: "Reconnect", retryable: false }, { status: 503 }),
		);
		expect(read.calls).toHaveLength(1);
		expect(JSON.parse(read.stderr).error).toMatchObject({ message: "Reconnect", retryable: false });
	});

	it("reads OnlyFans list pages or known IDs and rejects ambiguous arguments offline", async (): Promise<void> => {
		const base = ["onlyfans", "list-members", "--channel", "ch", "--json"];
		const page = ["--list-id", "12345", "--limit", "10", "--offset", "2"];
		const respond = (): Response => okJson({ success: true, data: {}, nextOffset: null });
		const preview = await runWithResponder(tempDir, [...base, ...page, "--dry-run"], respond);
		expect(preview.calls).toHaveLength(0);
		expect(JSON.parse(preview.stdout)).toMatchObject({ method: "POST", path: "/api/v1/onlyfans/lists/members" });
		const list = await runWithResponder(tempDir, [...base, ...page], respond);
		expect(list.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(list.calls[0]?.body).toEqual({ channelId: "ch", listId: "12345", limit: 10, offset: 2 });
		expect(JSON.parse(list.stdout).nextOffset).toBeNull();
		const lookup = await runWithResponder(tempDir, [...base, "--ids", "1,2"], respond);
		expect(lookup.calls[0]?.body).toEqual({ channelId: "ch", ids: ["1", "2"] });
		for (const args of [[], ["--ids", "1", "--list-id", "2"], ["--ids", "1", "--offset", "0"], ["--list-id", "2", "--limit", "51"]]) {
			const invalid = await runWithResponder(tempDir, [...base, ...args], respond);
			expect(invalid.exitCode).toBe(EXIT_CODES.USAGE);
			expect(invalid.calls).toHaveLength(0);
		}
	});

	it("executes OnlyFans message-stats and Fansly media/stats commands", async () => {
		const ofStats = await runWithResponder(
			tempDir,
			["onlyfans", "message-stats", "--channel", "ch_of_1", "--queue", "998877", "--json"],
			() =>
				okJson({
					success: true,
					data: { id: 998877, sentCount: 1, viewedCount: 1, purchasedCount: 1, purchasesSumm: 12 },
				}),
		);
		expect(ofStats.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(ofStats.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/onlyfans/conversations/message/stats",
		);
		expect(ofStats.calls[0]?.body).toEqual({
			channelId: "ch_of_1",
			queueId: "998877",
		});

		const flStats = await runWithResponder(
			tempDir,
			[
				"fansly",
				"media-stats",
				"--channel",
				"ch_fl_1",
				"--offer",
				"offer_123",
				"--source",
				"-1",
				"--json",
			],
			() => okJson({ success: true, data: { mediaOfferId: "offer_123", media: [] } }),
		);
		expect(flStats.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(flStats.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/fansly/analytics/media/detail",
		);
		expect(flStats.calls[0]?.body).toEqual({
			channelId: "ch_fl_1",
			mediaOfferId: "offer_123",
			source: -1,
		});

		const flHistory = await runWithResponder(
			tempDir,
			[
				"fansly",
				"purchase-history",
				"--channel",
				"ch_fl_1",
				"--media",
				"am_1",
				"--query",
				"alice",
				"--limit",
				"25",
				"--json",
			],
			() => okJson({ success: true, data: { accountMediaOrderHistory: [] } }),
		);
		expect(flHistory.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(flHistory.calls[0]?.url).toBe(
			"https://posttu.com/api/v1/fansly/media/purchase-history",
		);
		expect(flHistory.calls[0]?.body).toEqual({
			channelId: "ch_fl_1",
			accountMediaId: "am_1",
			accountQuery: "alice",
			limit: 25,
		});

		const flPermsDry = await runWithResponder(
			tempDir,
			[
				"fansly",
				"media-permissions",
				"--channel",
				"ch_fl_1",
				"--id",
				"bundle_1",
				"--offer-kind",
				"bundle",
				"--permissions",
				"[]",
				"--dry-run",
				"--json",
			],
			() => okJson({}),
		);
		expect(flPermsDry.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(flPermsDry.calls).toHaveLength(0);
		expect(JSON.parse(flPermsDry.stdout)).toMatchObject({
			dryRun: true,
			method: "POST",
			path: "/api/v1/fansly/media/permissions/update",
			body: {
				channelId: "ch_fl_1",
				id: "bundle_1",
				offerKind: "bundle",
				permissions: [],
			},
		});
	});
});

describe("recovering a write", () => {
	let dir: string;
	beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "posttu-recovery-")); });
	afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
	const create = ["posts", "create", "--channels", "ch", "--text", "test", "--now", "--idempotency-key", "intent-1"];

	it.each(["unconfirmed", "replayed"])("preserves the %s create receipt when a later read fails", async (mode) => {
		const headers = new Headers({ "X-Request-Id": "req_current" });
		if (mode === "unconfirmed") headers.set("Idempotency-Status", mode);
		else {
			headers.set("Idempotency-Replayed", "true");
			headers.set("Idempotency-Original-Request-Id", "req_original");
		}
		const result = await runWithResponder(dir, [...create, "--wait", "--json"], ({ method }) =>
			method === "POST" ? Response.json({ success: true, data: ["p1"] }, { headers })
				: Response.json({ success: false, error: "Missing read scope" }, { status: 403 }),
		);
		expect(result.calls.map(c => c.method)).toEqual(["POST", "GET"]);
		expect(result.exitCode).toBe(EXIT_CODES.AUTH);
		const { error } = JSON.parse(result.stderr);
		expect(error).toMatchObject({ code: "POST_READ_FAILED", details: { data: ["p1"] },
			receipt: { requestId: "req_current", endpoint: "/api/v1/posts/create" } });
		if (mode === "unconfirmed") expect(error.warning).toMatch(/do not resubmit/i);
		else expect(error.receipt).toMatchObject({ replayed: true, originalRequestId: "req_original" });
	});

	it.each([409, 502])("prints reconciliation IDs for HTTP %i", async (status) => {
		const result = await runWithResponder(dir, create, () => Response.json({
			success: false, code: "PARTIAL_WRITE", partial: true, data: ["p1", "p2"],
			outcomes: [{ id: "p1", accepted: true }, { id: "p2", accepted: false }],
		}, { status }));
		expect(result.exitCode).toBe(EXIT_CODES.ERROR);
		expect(result.stderr).toContain("posttu posts list --ids p1,p2");
		expect(result.calls).toHaveLength(1);
	});

	it.each([0, -1, "000", "bad id"])("refuses OnlyFans message receipt %j", async (id) => {
		const result = await runWithResponder(dir, ["onlyfans", "dm", "--channel", "ch", "--chat", "chat", "--text", "test", "--json"],
			() => Response.json({ success: true, status: 200, data: { id } }));
		expect(result.exitCode).toBe(EXIT_CODES.ERROR);
		expect(JSON.parse(result.stderr).error).toMatchObject({ outcome: "unconfirmed", retryable: false });
		expect(result.calls).toHaveLength(1);
	});
});
