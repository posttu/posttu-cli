import type {
	FanslySendMessageApiInput,
	FanvueApiBaseInput,
	PosttuPaths,
} from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { parseCsvList, parseNumberOption } from "../parsers";
import type { CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface ChannelOnlyOptions {
	channel: string;
}

interface OnlyfansBroadcastOptions {
	channel: string;
	text: string;
	price?: string;
	media?: string;
	preview?: string;
	lists?: string;
	excludeLists?: string;
	onlineOnly?: boolean;
	dryRun?: boolean;
}

interface OnlyfansDmOptions {
	channel: string;
	chat: string;
	text: string;
	price?: string;
	lockedText?: boolean;
	dryRun?: boolean;
}

interface FanslyDmOptions {
	channel: string;
	chat: string;
	text: string;
	price?: string;
	dryRun?: boolean;
}

interface FanvueBroadcastOptions {
	channel: string;
	text: string;
	price?: string;
	media?: string;
	dryRun?: boolean;
}

interface FanvueEarningsOptions {
	channel: string;
	creator?: string;
}

interface FanvueBroadcastPayload extends FanvueApiBaseInput {
	text: string;
	price?: number;
	mediaIds?: string[];
}

export function registerCreatorCommands(program: Command, runtime: CliRuntime): void {
	registerOnlyfansCommands(program, runtime);
	registerFanslyCommands(program, runtime);
	registerFanvueCommands(program, runtime);
}

function registerOnlyfansCommands(program: Command, runtime: CliRuntime): void {
	const ofCmd = program
		.command("onlyfans")
		.description("Automate OnlyFans creator profile, paywalled broadcasts, and direct messages");

	ofCmd
		.command("me")
		.description("Get the authenticated OnlyFans creator profile")
		.requiredOption("--channel <id>", "Connected OnlyFans channel ID")
		.action(async (opts: ChannelOnlyOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.onlyfans.accountMe({ channelId: opts.channel });
			writeOutput(runtime, globals, response);
		});

	ofCmd
		.command("broadcast")
		.description("Send an OnlyFans mass message broadcast (with optional PPV pricing)")
		.requiredOption("--channel <id>", "Connected OnlyFans channel ID")
		.requiredOption("--text <text>", "Broadcast message text")
		.option("--price <usd>", "Optional PPV price in USD (e.g. 15)")
		.option("--media <ids>", "Comma-separated vault media IDs")
		.option("--preview <ids>", "Comma-separated free preview media IDs")
		.option("--lists <ids>", "Comma-separated target fan list IDs or slugs (e.g. fans)")
		.option("--exclude-lists <ids>", "Comma-separated fan list IDs to exclude")
		.option("--online-only", "Only deliver to fans currently online", false)
		.option("--dry-run", "Preview the broadcast payload without sending", false)
		.action(async (opts: OnlyfansBroadcastOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const price = opts.price !== undefined ? parseNumberOption(opts.price, "--price") : undefined;
			const mediaIds = opts.media ? parseCsvList(opts.media) : undefined;
			const previewMediaIds = opts.preview ? parseCsvList(opts.preview) : undefined;
			const userLists = opts.lists ? parseCsvList(opts.lists) : undefined;
			const excludedUserLists = opts.excludeLists ? parseCsvList(opts.excludeLists) : undefined;

			const body: PosttuPaths["POST /api/v1/onlyfans/broadcasts"]["body"] = {
				channelId: opts.channel,
				text: opts.text,
				...(price !== undefined ? { price } : {}),
				...(mediaIds && mediaIds.length > 0 ? { mediaIds } : {}),
				...(previewMediaIds && previewMediaIds.length > 0 ? { previewMediaIds } : {}),
				...(userLists && userLists.length > 0 ? { user_lists: userLists } : {}),
				...(excludedUserLists && excludedUserLists.length > 0
					? { excluded_user_lists: excludedUserLists }
					: {}),
				...(opts.onlineOnly ? { online_only: true } : {}),
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/onlyfans/broadcasts",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.onlyfans.broadcasts(body);
			writeOutput(runtime, globals, response);
		});

	ofCmd
		.command("dm")
		.description("Send an OnlyFans direct message to a fan conversation")
		.requiredOption("--channel <id>", "Connected OnlyFans channel ID")
		.requiredOption("--chat <chatId>", "Target fan chat ID")
		.requiredOption("--text <text>", "Direct message text")
		.option("--price <usd>", "Optional PPV price in USD")
		.option("--locked-text", "Lock message text behind PPV price", false)
		.option("--dry-run", "Preview the DM payload without sending", false)
		.action(async (opts: OnlyfansDmOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const price = opts.price !== undefined ? parseNumberOption(opts.price, "--price") : undefined;

			const body: PosttuPaths["POST /api/v1/onlyfans/conversations/message/send"]["body"] = {
				channelId: opts.channel,
				platform: "ONLYFANS",
				chatId: opts.chat,
				messageData: {
					message: opts.text,
					...(price !== undefined ? { price } : {}),
					...(opts.lockedText ? { onlyfans: { lockedText: true } } : {}),
				},
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/onlyfans/conversations/message/send",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.onlyfans.conversationsMessageSend(body);
			writeOutput(runtime, globals, response);
		});
}

function registerFanslyCommands(program: Command, runtime: CliRuntime): void {
	const fanslyCmd = program
		.command("fansly")
		.description("Automate Fansly creator profile, direct messages, and earnings");

	fanslyCmd
		.command("me")
		.description("Get the authenticated Fansly creator profile")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.action(async (opts: ChannelOnlyOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.fansly.accountMe({ channelId: opts.channel });
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("dm")
		.description("Send a Fansly direct message")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.requiredOption("--chat <chatId>", "Target Fansly chat ID")
		.requiredOption("--text <text>", "Direct message text")
		.option("--price <usd>", "Optional PPV price in USD")
		.option("--dry-run", "Preview the DM payload without sending", false)
		.action(async (opts: FanslyDmOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const price = opts.price !== undefined ? parseNumberOption(opts.price, "--price") : undefined;

			const body: FanslySendMessageApiInput = {
				channelId: opts.channel,
				chatId: opts.chat,
				messageData: {
					message: opts.text,
					...(price !== undefined ? { price } : {}),
				},
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/fansly/conversations/message/send",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.fansly.conversationsMessageSend(body);
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("earnings")
		.description("Fetch Fansly creator earnings summary")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.action(async (opts: ChannelOnlyOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.fansly.earningsSummary({ channelId: opts.channel });
			writeOutput(runtime, globals, response);
		});
}

function registerFanvueCommands(program: Command, runtime: CliRuntime): void {
	const fanvueCmd = program
		.command("fanvue")
		.description("Automate Fanvue creator profile, mass message broadcasts, and earnings");

	fanvueCmd
		.command("me")
		.description("Get the authenticated Fanvue creator profile")
		.requiredOption("--channel <id>", "Connected Fanvue channel ID")
		.action(async (opts: ChannelOnlyOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.fanvue.accountMe({ channelId: opts.channel });
			writeOutput(runtime, globals, response);
		});

	fanvueCmd
		.command("broadcast")
		.description("Send a Fanvue mass message broadcast")
		.requiredOption("--channel <id>", "Connected Fanvue channel ID")
		.requiredOption("--text <text>", "Broadcast message text")
		.option("--price <usd>", "Optional PPV price in USD")
		.option("--media <ids>", "Comma-separated media IDs")
		.option("--dry-run", "Preview the broadcast payload without sending", false)
		.action(async (opts: FanvueBroadcastOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const price = opts.price !== undefined ? parseNumberOption(opts.price, "--price") : undefined;
			const mediaIds = opts.media ? parseCsvList(opts.media) : undefined;

			const body: FanvueBroadcastPayload = {
				channelId: opts.channel,
				text: opts.text,
				...(price !== undefined ? { price } : {}),
				...(mediaIds && mediaIds.length > 0 ? { mediaIds } : {}),
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/fanvue/broadcasts/send",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.fanvue.broadcastsSend(body);
			writeOutput(runtime, globals, response);
		});

	fanvueCmd
		.command("earnings")
		.description("Fetch Fanvue creator earnings insights (or creator summary with --creator)")
		.requiredOption("--channel <id>", "Connected Fanvue channel ID")
		.option("--creator <uuid>", "Optional creator user UUID for earnings summary endpoint")
		.action(async (opts: FanvueEarningsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = opts.creator
				? await client.fanvue.earningsSummary({
						channelId: opts.channel,
						creatorUserUuid: opts.creator,
					})
				: await client.fanvue.earnings({ channelId: opts.channel });
			writeOutput(runtime, globals, response);
		});
}
