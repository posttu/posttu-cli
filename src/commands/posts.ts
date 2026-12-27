import { PosttuApiError, type PosttuReceipt, type ApiCreatePost, type ApprovePost, type ListPostsQuery, type RejectPost, type PublishingSummary, type PublishWaitResult } from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput, writeReceipt } from "../output";
import { parseCsvList, parseIntegerOption, parsePositiveIntegerOption } from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface PostsListOptions {
	status?: string;
	phase?: ListPostsQuery["phase"];
	ids?: string;
	updatedSince?: string;
	limit?: string;
	from?: string;
	to?: string;
	cursor?: string;
}

interface PostsCreateOptions {
	text?: string;
	channels?: string;
	schedule?: string;
	now?: boolean;
	draft?: boolean;
	media?: string;
	title?: string;
	nsfw?: boolean;
	autoShift?: boolean;
	wait?: boolean;
	deadline?: string;
	idempotencyKey?: string;
	dryRun?: boolean;
}

interface PostsDeleteOptions {
	dryRun?: boolean;
}

interface PostsApproveOptions {
	ids?: string;
	mode?: string;
	dryRun?: boolean;
}

interface PostsRejectOptions {
	ids?: string;
	reason?: string;
	dryRun?: boolean;
}

function describePublishing(id: string, state?: PublishingSummary): string {
	if (!state) return `${id} — Check publication with posttu posts get ${id}`;
	return [
		id,
		state.phase.replaceAll("_", " "),
		state.reason?.message,
		state.nextAttemptAt && `Next attempt ${state.nextAttemptAt}`,
		state.nextAction !== "none" && `Next action ${state.nextAction.replaceAll("_", " ")}`,
	].filter(Boolean).join(" · ");
}

function describeWait(result: PublishWaitResult): string {
	return `${describePublishing(result.id, result.post?.publishing)} · ${result.outcome} · ${result.statusUrl}`;
}

function validateWait(timeout?: number): void {
	if (timeout !== undefined && timeout > 2_147_483_647) {
		throw new CliError("Timeout exceeds 2147483647 ms.", EXIT_CODES.USAGE, "INVALID_TIMEOUT");
	}
}

export function registerPostsCommands(program: Command, runtime: CliRuntime): void {
	const postsCmd = program
		.command("posts")
		.description("Create, schedule, list, inspect, approve, reject, and delete social posts");

	postsCmd
		.command("list")
		.description("List scheduled, draft, published, or pending posts")
		.option("--status <statuses>", "Filter by post status (comma-separated, e.g. SCHEDULED,DRAFT)")
		.option("--phase <phase>", "Filter by publishing phase, including delayed and retry_scheduled")
		.option("--ids <ids>", "Read up to 100 comma-separated post IDs")
		.option("--updated-since <iso>", "Read changes in update order, starting at this instant")
		.option("--limit <n>", "Maximum number of posts to return")
		.option("--from <iso>", "Start date/time filter (ISO-8601)")
		.option("--to <iso>", "End date/time filter (ISO-8601)")
		.option("--cursor <cursor>", "Pagination cursor")
		.action(async (opts: PostsListOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);

			const query: ListPostsQuery = {};
			if (opts.limit !== undefined) {
				query.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			}
			if (opts.from) query.from = opts.from;
			if (opts.to) query.to = opts.to;
			if (opts.cursor) query.cursor = opts.cursor;

			if (opts.phase) query.phase = opts.phase;
			if (opts.updatedSince) query.updatedSince = opts.updatedSince;
			if (opts.ids !== undefined) query.ids = parseCsvList(opts.ids);
			if (opts.status !== undefined) {
				query.statuses = parseCsvList(opts.status).map((s) => s.toUpperCase()) as ListPostsQuery["statuses"];
			}
			const response = await client.posts.list(query);
			const lines = response.data?.map((post) => describePublishing(post.id, post.publishing));
			if (response.cursor) lines?.push(`Next cursor ${response.cursor}`);
			writeOutput(runtime, globals, response, lines?.join("\n") || "No matching posts.");
		});

	postsCmd
		.command("create")
		.description("Create, draft, or schedule a post across one or more channels")
		.option("--text <text>", "Post caption or body text")
		.requiredOption("--channels <ids>", "Comma-separated channel IDs (e.g. chn_1,chn_2)")
		.option("--schedule <iso>", "ISO-8601 timestamp to schedule the post")
		.option("--wait", "Check every post until publication, intervention or --timeout (ms)")
		.option("--deadline <iso>", "Stop new publishing attempts after this ISO-8601 time")
		.option("--idempotency-key <key>", "Use one stable key per intended create")
		.option("--now", "Publish immediately instead of scheduling", false)
		.option("--draft", "Save post as a draft", false)
		.option("--media <ids>", "Comma-separated media IDs (e.g. med_1,med_2)")
		.option("--title <title>", "Optional post title (e.g. YouTube, Reddit, LinkedIn)")
		.option("--nsfw", "Mark post as NSFW", false)
		.option("--auto-shift", "Automatically shift schedule slot on platform rate limits", false)
		.option("--dry-run", "Preview the API payload without sending a request", false)
		.action(async (opts: PostsCreateOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			if (opts.wait) validateWait(globals.timeout);
			const headers = opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : undefined;
			const channels = parseCsvList(opts.channels ?? "");
			if (channels.length === 0) {
				throw new CliError(
					"At least one channel ID is required via --channels.",
					EXIT_CODES.USAGE,
					"MISSING_CHANNELS",
				);
			}

			if (opts.now && (opts.schedule || opts.draft)) {
				throw new CliError(
					"Conflicting flags: --now cannot be combined with --schedule or --draft.",
					EXIT_CODES.USAGE,
					"CONFLICTING_OPTIONS",
				);
			}

			const media = opts.media ? parseCsvList(opts.media) : undefined;
			if (!opts.text?.trim() && !media?.length && !opts.title?.trim())
				throw new CliError("Provide --text, --title or --media", EXIT_CODES.USAGE, "EMPTY_POST");
			const shouldPostImmediately = Boolean(opts.now && !opts.draft && !opts.schedule);

			const body: ApiCreatePost = {
				postDetails: {
					base: {
						text: opts.text ?? "",
						...(opts.title ? { title: opts.title } : {}),
						...(media && media.length > 0 ? { media } : {}),
						...(opts.schedule ? { timestamp: opts.schedule } : {}),
						shouldPostImmediately,
						...(opts.deadline ? { publishDeadline: opts.deadline } : {}),
						...(opts.nsfw ? { isNsfw: true } : {}),
					},
					channels,
				},
				...(opts.draft !== undefined ? { isDraft: Boolean(opts.draft) } : {}),
				...(opts.autoShift ? { autoShiftOnLimit: true } : {}),
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/posts/create",
					...(headers ? { headers } : {}),
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			// Keep the accepted write separate from any later status lookup failure.
			// JSON stderr is buffered and discarded if the command subsequently fails.
			let creationReceipt: PosttuReceipt | undefined;
			const response = await client.posts.create(body, {
				headers,
				onReceipt(receipt) {
					creationReceipt = receipt;
					writeReceipt(runtime, globals, receipt);
				},
			});
			if (!response.data?.length) {
				writeOutput(runtime, globals, response, "No post IDs returned. Verify the submission before sending again.");
				return;
			}
			if (!opts.wait) {
				const lines = response.data.map((id) => describePublishing(id, response.receipts?.find((r) => r.id === id)?.publishing));
				writeOutput(runtime, globals, response, lines.join("\n"));
				return;
			}
			const checks = await Promise.allSettled(response.data.map((id) =>
				client.posts.waitForPublish(id, { timeoutMs: globals.timeout }),
			));
			const results = checks.map((check, index) => check.status === "fulfilled"
				? check.value
				: { id: response.data[index], outcome: "unconfirmed" });
			const failed = checks.find((check) => check.status === "rejected");
			if (failed?.status === "rejected") {
				const authError = failed.reason instanceof PosttuApiError && [401, 403].includes(failed.reason.status);
				throw new CliError(
					`Created ${response.data.join(", ")}. Check existing IDs with posts:read before posting again.`,
					authError ? EXIT_CODES.AUTH : EXIT_CODES.ERROR, "POST_READ_FAILED", { ...response, results },
					creationReceipt,
				);
			}
			writeOutput(runtime, globals, { ...response, results }, checks.map((check) =>
				check.status === "fulfilled" ? describeWait(check.value) : "Unconfirmed",
			).join("\n"));
		});

	postsCmd
		.command("get <id>")
		.description("Fetch a post and related destinations by ID")
		.option("--wait", "Wait for a result or action, bounded by --timeout (ms)")
		.action(async (id: string, opts: { wait?: boolean }, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			if (opts.wait) {
				validateWait(globals.timeout);
				const result = await client.posts.waitForPublish(id, { timeoutMs: globals.timeout });
				writeOutput(runtime, globals, result, describeWait(result));
				return;
			}
			const response = await client.posts.get(id);
			const target = response.data?.posts?.find((post) => post.id === id);
			writeOutput(runtime, globals, response, describePublishing(id, target?.publishing));
		});

	postsCmd
		.command("draft <id>")
		.description("Move one eligible post to draft to stop pending attempts")
		.option("--revision <n>", "Require the current publishing revision")
		.option("--confirmed-not-published", "I checked the destination and the post is absent. Requires --revision.")
		.option("--dry-run", "Preview the change without submitting it")
		.action(async (id: string, opts: { revision?: string; confirmedNotPublished?: boolean; dryRun?: boolean }, cmd: Command) => {
			const globals = readGlobals(cmd);
			const expectedRevision = opts.revision === undefined ? undefined : parseIntegerOption(opts.revision, "--revision");
			if (expectedRevision !== undefined && expectedRevision < 0) {
				throw new CliError("Revision must be nonnegative.", EXIT_CODES.USAGE, "INVALID_REVISION");
			}
			if (opts.confirmedNotPublished && expectedRevision === undefined) {
				throw new CliError("Check the post and supply --revision before recovery.", EXIT_CODES.USAGE, "INVALID_REVISION");
			}
			const body = { postId: id, isMultiPost: false, expectedRevision, confirmedNotPublished: opts.confirmedNotPublished };
			if (opts.dryRun) {
				writeDryRun(runtime, globals, {
					dryRun: true, method: "PATCH", path: "/api/v1/posts/draft",
					baseUrl: resolveAuth(runtime, globals).baseUrl, body,
				});
				return;
			}
			const { client } = createClientContext(runtime, globals);
			writeOutput(runtime, globals, await client.posts.draft(body, { maxRetries: 0 }));
		});

	postsCmd
		.command("delete <id>")
		.description("Delete a post by ID")
		.option("--dry-run", "Preview the delete request without executing it", false)
		.action(async (id: string, opts: PostsDeleteOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "DELETE",
					path: `/api/v1/posts/${encodeURIComponent(id)}`,
					baseUrl: auth.baseUrl,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.posts.delete(id);
			writeOutput(runtime, globals, response);
		});

	postsCmd
		.command("approve")
		.description("Approve one or more posts in the approval queue")
		.requiredOption("--ids <ids>", "Comma-separated post IDs to approve")
		.option("--mode <mode>", "Schedule mode: SCHEDULE_APPROVED or WAIT_FOR_ALL")
		.option("--dry-run", "Preview the approval request without sending it", false)
		.action(async (opts: PostsApproveOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const postIds = parseCsvList(opts.ids ?? "");
			if (postIds.length === 0) {
				throw new CliError("At least one post ID is required via --ids.", EXIT_CODES.USAGE, "MISSING_IDS");
			}

			let scheduleMode: ApprovePost["scheduleMode"];
			if (opts.mode) {
				const upper = opts.mode.trim().toUpperCase();
				if (upper !== "SCHEDULE_APPROVED" && upper !== "WAIT_FOR_ALL") {
					throw new CliError(
						`Invalid --mode "${opts.mode}". Expected SCHEDULE_APPROVED or WAIT_FOR_ALL.`,
						EXIT_CODES.USAGE,
						"INVALID_MODE",
					);
				}
				scheduleMode = upper;
			}

			const body: ApprovePost = {
				postIds,
				...(scheduleMode ? { scheduleMode } : {}),
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/posts/approve",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.posts.approve(body);
			writeOutput(runtime, globals, response);
		});

	postsCmd
		.command("reject")
		.description("Reject one or more posts in the approval queue")
		.requiredOption("--ids <ids>", "Comma-separated post IDs to reject")
		.option("--reason <text>", "Optional rejection feedback reason")
		.option("--dry-run", "Preview the rejection request without sending it", false)
		.action(async (opts: PostsRejectOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const postIds = parseCsvList(opts.ids ?? "");
			if (postIds.length === 0) {
				throw new CliError("At least one post ID is required via --ids.", EXIT_CODES.USAGE, "MISSING_IDS");
			}

			const body: RejectPost = {
				postIds,
				...(opts.reason ? { reason: opts.reason } : {}),
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/posts/reject",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.posts.reject(body);
			writeOutput(runtime, globals, response);
		});
}
