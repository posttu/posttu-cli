import type { ApiCreatePost, ApprovePost, ListPostsQuery, RejectPost } from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { parseCsvList, parsePositiveIntegerOption } from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface PostsListOptions {
	status?: string;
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function registerPostsCommands(program: Command, runtime: CliRuntime): void {
	const postsCmd = program
		.command("posts")
		.description("Create, schedule, list, inspect, approve, reject, and delete social posts");

	postsCmd
		.command("list")
		.description("List scheduled, draft, published, or pending posts")
		.option("--status <statuses>", "Filter by post status (comma-separated, e.g. SCHEDULED,DRAFT)")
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

			const response = await client.posts.list(query);

			if (opts.status && isRecord(response) && Array.isArray(response.data)) {
				const allowed = new Set(parseCsvList(opts.status).map((s) => s.toUpperCase()));
				const filtered = response.data.filter((item: unknown) => {
					if (!isRecord(item)) return false;
					const statusVal =
						typeof item.postStatus === "string"
							? item.postStatus
							: typeof item.status === "string"
								? item.status
								: "";
					return allowed.has(statusVal.toUpperCase());
				});
				writeOutput(runtime, globals, { ...response, data: filtered });
				return;
			}

			writeOutput(runtime, globals, response);
		});

	postsCmd
		.command("create")
		.description("Create, draft, or schedule a post across one or more channels")
		.option("--text <text>", "Post caption or body text")
		.requiredOption("--channels <ids>", "Comma-separated channel IDs (e.g. chn_1,chn_2)")
		.option("--schedule <iso>", "ISO-8601 timestamp to schedule the post")
		.option("--now", "Publish immediately instead of scheduling", false)
		.option("--draft", "Save post as a draft", false)
		.option("--media <ids>", "Comma-separated media IDs (e.g. med_1,med_2)")
		.option("--title <title>", "Optional post title (e.g. YouTube, Reddit, LinkedIn)")
		.option("--nsfw", "Mark post as NSFW", false)
		.option("--auto-shift", "Automatically shift schedule slot on platform rate limits", false)
		.option("--dry-run", "Preview the API payload without sending a request", false)
		.action(async (opts: PostsCreateOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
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
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.posts.create(body);
			writeOutput(runtime, globals, response);
		});

	postsCmd
		.command("get <id>")
		.description("Fetch a single post by ID")
		.action(async (id: string, _opts: Record<string, unknown>, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.posts.get(id);
			writeOutput(runtime, globals, response);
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
