import type { PosttuPaths, SendComment, SendMessage } from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { parseNonNegativeIntegerOption, parseNumberOption, parsePositiveIntegerOption } from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

const COMMENT_PLATFORMS = [
	"TWITTER",
	"INSTAGRAM",
	"REDDIT",
	"ONLYFANS",
	"FANSLY",
	"FANVUE",
	"TIKTOK",
	"REDGIFS",
	"THREADS",
	"SNAPCHAT",
	"BLUESKY",
	"YOUTUBE",
	"LINKEDIN",
	"FACEBOOK",
	"PINTEREST",
	"MESSENGER",
	"SLACK",
	"TELEGRAM",
	"DISCORD",
	"GOOGLE_BUSINESS",
	"MASTODON",
	"HACKERNEWS",
	"SUBSTACK",
] as const;

const DM_PLATFORMS = [
	"ONLYFANS",
	"FANSLY",
	"FANVUE",
	"MESSENGER",
	"FACEBOOK",
	"INSTAGRAM",
	"MASTODON",
	"BLUESKY",
	"TWITTER",
] as const;

type CommentPlatform = SendComment["platform"];
type DmPlatform = SendMessage["platform"];

interface InboxListOptions {
	limit?: string;
	offset?: string;
	type?: string;
	sort?: string;
	unread?: boolean;
	pinned?: boolean;
	archived?: boolean;
}

interface InboxReplyOptions {
	item: string;
	text: string;
	channel?: string;
	platform?: string;
	postId?: string;
	commentId?: string;
	dryRun?: boolean;
}

interface InboxDmOptions {
	channel: string;
	to: string;
	text?: string;
	media?: string;
	platform?: string;
	price?: string;
	recipient?: string;
	dryRun?: boolean;
}

function parseCommentPlatform(raw: string): CommentPlatform {
	const upper = raw.trim().toUpperCase();
	if ((COMMENT_PLATFORMS as readonly string[]).includes(upper)) {
		return upper as CommentPlatform;
	}
	throw new CliError(
		`Unsupported platform "${raw}". Expected one of: ${COMMENT_PLATFORMS.join(", ")}.`,
		EXIT_CODES.USAGE,
		"INVALID_PLATFORM",
	);
}

function parseDmPlatform(raw: string): DmPlatform {
	const upper = raw.trim().toUpperCase();
	if ((DM_PLATFORMS as readonly string[]).includes(upper)) {
		return upper as DmPlatform;
	}
	throw new CliError(
		`Unsupported DM platform "${raw}". Expected one of: ${DM_PLATFORMS.join(", ")}.`,
		EXIT_CODES.USAGE,
		"INVALID_PLATFORM",
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function findInboxItemMetadata(
	payload: unknown,
	itemId: string,
):
	| { channelId?: string; platform?: string; externalPostId?: string; externalCommentId?: string }
	| undefined {
	const searchArrays: unknown[] = [];
	if (Array.isArray(payload)) {
		searchArrays.push(payload);
	} else if (isRecord(payload)) {
		for (const candidate of [payload.data, payload.items, payload.conversations, payload.comments]) {
			if (Array.isArray(candidate)) searchArrays.push(candidate);
		}
		if (isRecord(payload.data)) {
			for (const candidate of [payload.data.items, payload.data.conversations, payload.data.comments]) {
				if (Array.isArray(candidate)) searchArrays.push(candidate);
			}
		}
	}

	for (const list of searchArrays) {
		if (!Array.isArray(list)) continue;
		for (const entry of list) {
			if (!isRecord(entry)) continue;
			if (entry.id === itemId) {
				return {
					channelId: typeof entry.channelId === "string" ? entry.channelId : undefined,
					platform: typeof entry.platform === "string" ? entry.platform : undefined,
					externalPostId: typeof entry.externalPostId === "string" ? entry.externalPostId : undefined,
					externalCommentId:
						typeof entry.externalCommentId === "string" ? entry.externalCommentId : undefined,
				};
			}
		}
	}
	return undefined;
}

export function registerInboxCommands(program: Command, runtime: CliRuntime): void {
	const inboxCmd = program
		.command("inbox")
		.description("Read your unified inbox, reply to comments/mentions, and send DMs");

	inboxCmd
		.command("list")
		.description("List unified inbox conversations, comments, and mentions")
		.option("--limit <n>", "Maximum number of items to return")
		.option("--offset <n>", "Offset for pagination")
		.option("--type <type>", "Filter by inbox item type")
		.option("--sort <sort>", "Sort order")
		.option("--unread", "Only return unread items", false)
		.option("--pinned", "Only return pinned items", false)
		.option("--archived", "Include or filter archived items", false)
		.action(async (opts: InboxListOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);

			const query: NonNullable<PosttuPaths["GET /api/v1/inbox"]["query"]> = {};
			if (opts.limit !== undefined) {
				query.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			}
			if (opts.offset !== undefined) {
				query.offset = parseNonNegativeIntegerOption(opts.offset, "--offset");
			}
			if (opts.type) query.type = opts.type;
			if (opts.sort) query.sort = opts.sort;
			if (opts.unread) query.isRead = false;
			if (opts.pinned) query.isPinned = true;
			if (opts.archived) query.isArchived = true;

			const response = await client.inbox.list(query);
			writeOutput(runtime, globals, response);
		});

	inboxCmd
		.command("reply")
		.description("Reply to an inbox comment or mention item")
		.requiredOption("--item <id>", "Inbox item ID to reply to")
		.requiredOption("--text <text>", "Reply message text")
		.option("--channel <id>", "Channel ID (auto-resolved from inbox when omitted)")
		.option("--platform <platform>", "Platform name (e.g. TWITTER, INSTAGRAM, YOUTUBE)")
		.option("--post-id <id>", "External post ID override")
		.option("--comment-id <id>", "External comment ID override")
		.option("--dry-run", "Preview the reply payload without sending", false)
		.action(async (opts: InboxReplyOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			let channelId = opts.channel;
			let platformStr = opts.platform;
			let externalPostId = opts.postId;
			let externalCommentId = opts.commentId;

			if ((!channelId || !platformStr) && !opts.dryRun) {
				const { client } = createClientContext(runtime, globals);
				const inboxList = await client.inbox.list({ limit: 50 });
				const resolved = findInboxItemMetadata(inboxList, opts.item);
				channelId = channelId ?? resolved?.channelId;
				platformStr = platformStr ?? resolved?.platform;
				externalPostId = externalPostId ?? resolved?.externalPostId;
				externalCommentId = externalCommentId ?? resolved?.externalCommentId;
			}

			if (!channelId || !platformStr) {
				throw new CliError(
					"Could not determine --channel and --platform for this inbox item. Please pass --channel <id> and --platform <platform>.",
					EXIT_CODES.USAGE,
					"MISSING_INBOX_CONTEXT",
				);
			}

			const body: SendComment = {
				platform: parseCommentPlatform(platformStr),
				channelId,
				inboxItemId: opts.item,
				isReply: true,
				...(externalPostId ? { externalPostId } : {}),
				...(externalCommentId ? { externalCommentId } : {}),
				messageData: {
					message: opts.text,
				},
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/inbox/send-comment",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.inbox.sendComment(body);
			writeOutput(runtime, globals, response);
		});

	inboxCmd
		.command("dm")
		.description("Send a direct message from the unified inbox")
		.requiredOption("--channel <id>", "Connected channel ID")
		.requiredOption("--to <chatId>", "Target conversation/chat ID")
		.option("--text <text>", "Direct message text")
		.option("--media <ids>", "Comma-separated LIVE upload IDs")
		.option(
			"--platform <platform>",
			"Platform (ONLYFANS, FANSLY, FANVUE, INSTAGRAM, TWITTER, FACEBOOK, MESSENGER, BLUESKY, MASTODON)",
		)
		.option("--price <usd>", "Optional PPV price in USD (creator platforms)")
		.option("--recipient <id>", "Optional recipient user ID")
		.option("--dry-run", "Preview the DM payload without sending", false)
		.action(async (opts: InboxDmOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const platform = parseDmPlatform(opts.platform ?? inferPlatformFromChannelId(opts.channel));
			const price = opts.price !== undefined ? parseNumberOption(opts.price, "--price") : undefined;

			const ids =
				opts.media
					?.split(",")
					.map((s) => s.trim())
					.filter(Boolean) ?? [];
			if (!opts.text?.trim() && !ids.length)
				throw new CliError("Provide --text or --media", EXIT_CODES.USAGE, "EMPTY_MESSAGE");
			const body: SendMessage = {
				platform,
				channelId: opts.channel,
				chatId: opts.to,
				...(opts.recipient ? { recipientId: opts.recipient } : {}),
				messageData: {
					message: opts.text,
					...(ids.length
						? { media: ids.map((id, order) => ({ item: { id, source: "POSTTU" as const }, order })) }
						: {}),
					...(price !== undefined ? { price } : {}),
				},
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/inbox/send-message",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.inbox.sendMessage(body);
			writeOutput(runtime, globals, response);
		});
}

function inferPlatformFromChannelId(channelId: string): string {
	const lower = channelId.toLowerCase();
	for (const platform of DM_PLATFORMS) {
		if (lower.includes(platform.toLowerCase())) {
			return platform;
		}
	}
	throw new CliError(
		`Unable to infer DM platform from channel ID "${channelId}". Pass --platform <${DM_PLATFORMS.join("|")}>.`,
		EXIT_CODES.USAGE,
		"MISSING_PLATFORM",
	);
}
