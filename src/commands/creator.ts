import type {
	FanslySendMessageApiInput,
	CreateBroadcast,
	PosttuPaths,
} from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import {
	parseCsvList,
	parseIntegerOption,
	parseNonNegativeIntegerOption,
	parseJsonInput,
	parseNumberOption,
	parsePositiveIntegerOption,
} from "../parsers";
import { rawTransport, executeRawApiRequest } from "../raw-http";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

const DEFAULT_TIMEOUT_MS = 30_000;

interface ChannelOnlyOptions {
	channel: string;
}

interface OnlyfansListMembersOptions extends ChannelOnlyOptions {
	listId?: string;
	ids?: string;
	limit?: string;
	offset?: string;
	dryRun?: boolean;
}

interface OnlyfansMessageStatsOptions {
	channel: string;
	queue: string;
}

interface FanslyMediaIdsOptions {
	channel: string;
	ids: string;
}

interface FanslyMediaOfferLocationOptions {
	channel: string;
	location: string;
	locationType: string;
}

interface FanslyMediaStatsOptions {
	channel: string;
	offer: string;
	source?: string;
	after?: string;
	before?: string;
}

interface FanslyTopMediaOptions {
	channel: string;
	source?: string;
	after?: string;
	before?: string;
	limit?: string;
	sortBy?: string;
}

interface FanslyDeletedBroadcastStatsOptions {
	channel: string;
	limit?: string;
	offset?: string;
	before?: string;
}

interface FanslyPurchaseHistoryOptions {
	channel: string;
	media?: string;
	bundle?: string;
	query?: string;
	accountIds?: string;
	before?: string;
	limit?: string;
}

interface FanslyMediaPermissionsOptions {
	channel: string;
	id: string;
	offerKind?: string;
	permissions: string;
	dryRun?: boolean;
}

interface OnlyfansBroadcastOptions {
	channel: string;
	text: string;
	price?: string;
	media?: string;
	preview?: string;
	lists: string;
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
	lists: string;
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
		.command("list-members")
		.description("Page through an OnlyFans list or look up known users")
		.requiredOption("--channel <id>", "Connected OnlyFans channel ID")
		.option("--list-id <id>", "Numeric custom list ID")
		.option("--ids <csv>", "Comma-separated user IDs")
		.option("--limit <n>", "List page size from 1 to 50, default 20")
		.option("--offset <n>", "List offset from nextOffset, default 0")
		.option("--dry-run", "Preview the request without sending it")
		.action(async (opts: OnlyfansListMembersOptions, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			const ids = opts.ids === undefined ? undefined : parseCsvList(opts.ids);
			if (
				(opts.listId === undefined) === (ids === undefined) ||
				(ids && (!ids.length || opts.limit !== undefined || opts.offset !== undefined)) ||
				(opts.listId !== undefined && !/^[1-9]\d*$/.test(opts.listId))
			) {
				throw new CliError("Use --list-id with optional --limit and --offset, or --ids alone.", EXIT_CODES.USAGE, "INVALID_SELECTOR");
			}
			const limit = opts.limit === undefined ? undefined : parsePositiveIntegerOption(opts.limit, "--limit");
			if (limit !== undefined && limit > 50)
				throw new CliError("--limit cannot exceed 50.", EXIT_CODES.USAGE, "INVALID_LIMIT");
			const offset = opts.offset === undefined ? undefined : parseNonNegativeIntegerOption(opts.offset, "--offset");
			const body = ids ? { channelId: opts.channel, ids } : { channelId: opts.channel, listId: opts.listId, limit, offset };
			const path = "/api/v1/onlyfans/lists/members";
			const auth = resolveAuth(runtime, globals);
			if (opts.dryRun) {
				writeDryRun(runtime, globals, { dryRun: true, method: "POST", path, baseUrl: auth.baseUrl, body });
				return;
			}
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path,
				body,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	for (const kind of ["blocked", "restricted"] as const) {
		ofCmd
			.command("fans-" + kind)
			.description("List " + kind + " fans without changing access")
			.requiredOption("--channel <id>", "Connected OnlyFans channel ID")
			.option("--limit <n>", "Page size")
			.option("--offset <n>", "Number of fans to skip")
			.action(async (opts: ChannelOnlyOptions & { limit?: string; offset?: string }, cmd: Command): Promise<void> => {
				const globals = readGlobals(cmd);
				const body = {
					channelId: opts.channel,
					...(opts.limit ? { limit: parsePositiveIntegerOption(opts.limit, "--limit") } : {}),
					...(opts.offset ? { offset: parseNonNegativeIntegerOption(opts.offset, "--offset") } : {}),
				};
				const { client } = createClientContext(runtime, globals);
				const response = kind === "blocked"
					? await client.onlyfans.fansBlocked(body)
					: await client.onlyfans.fansRestricted(body);
				writeOutput(runtime, globals, response);
			});
	}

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
		.requiredOption("--lists <ids>", "Comma-separated target fan list IDs or slugs (e.g. fans)")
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

			const body: CreateBroadcast = {
    channelFilters:[{platform:"ONLYFANS",channelId:opts.channel,list:userLists??[],excludeList:excludedUserLists}],
    message:opts.text,price,
    media:[...(mediaIds??[]),...(previewMediaIds??[])].map(id=>({item:{id,source:"ONLYFANS",sourceChannelId:opts.channel}})),
    mediaPreviewIds:previewMediaIds,
    onlyfans:opts.onlineOnly?{onlineOnly:true}:undefined,
   };
   if(!body.media?.length)delete body.media;

   if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/broadcasts",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.broadcasts.create(body);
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

	ofCmd
		.command("message-stats")
		.description("Get delivery, view, purchase, and reaction statistics for an OnlyFans message")
		.requiredOption("--channel <id>", "Connected OnlyFans channel ID")
		.requiredOption("--queue <queueId>", "OnlyFans message queue ID")
		.action(async (opts: OnlyfansMessageStatsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/onlyfans/conversations/message/stats",
				body: {
					channelId: opts.channel,
					queueId: opts.queue,
				},
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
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
		.option("--price <usd>", "Lock the text for $1–$1,000 USD")
		.option("--dry-run", "Preview the DM payload without sending", false)
		.action(async (opts: FanslyDmOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const price = opts.price !== undefined ? parseNumberOption(opts.price, "--price") : undefined;

			if (price !== undefined && (price < 1 || price > 1000)) {
				throw new CliError("Fansly locked text requires $1–$1,000.", EXIT_CODES.USAGE, "INVALID_PRICE");
			}
			const body: FanslySendMessageApiInput = {
				channelId: opts.channel,
				chatId: opts.chat,
				messageData: price === undefined
					? { message: opts.text }
					: { fansly: { lockedText: [{ text: opts.text, permissions: [{ price }] }] } },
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

	fanslyCmd
		.command("account-media")
		.description("Fetch Fansly account media items (including permissions and saleStats) by IDs")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.requiredOption("--ids <csv>", "Comma-separated account media IDs")
		.action(async (opts: FanslyMediaIdsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const ids = parseCsvList(opts.ids);
			if (ids.length === 0) {
				throw new CliError("--ids must include at least one ID.", EXIT_CODES.USAGE, "INVALID_IDS");
			}
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/media/account/get",
				body: { channelId: opts.channel, ids },
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("media-bundles")
		.description("Fetch Fansly media bundles (including permissions and saleStats) by IDs")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.requiredOption("--ids <csv>", "Comma-separated media bundle IDs")
		.action(async (opts: FanslyMediaIdsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const ids = parseCsvList(opts.ids);
			if (ids.length === 0) {
				throw new CliError("--ids must include at least one ID.", EXIT_CODES.USAGE, "INVALID_IDS");
			}
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/media/bundles/get",
				body: { channelId: opts.channel, ids },
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("media-offers-location")
		.description("List Fansly media offers associated with a location (message, post, etc.)")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.requiredOption("--location <id>", "Location ID (e.g. message ID or post ID)")
		.requiredOption("--location-type <type>", "Fansly location type integer")
		.action(async (opts: FanslyMediaOfferLocationOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const locationType = parseIntegerOption(opts.locationType, "--location-type");
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/media/offers/location",
				body: {
					channelId: opts.channel,
					locationId: opts.location,
					locationType,
				},
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("media-stats")
		.description("Fetch creator per-media view and watch statistics for a Fansly media offer")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.requiredOption("--offer <id>", "Fansly media offer ID")
		.option("--source <n>", "Traffic source filter (default -1 for all)")
		.option("--after <ms>", "Start timestamp in epoch milliseconds")
		.option("--before <ms>", "End timestamp in epoch milliseconds")
		.action(async (opts: FanslyMediaStatsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const body: Record<string, unknown> = {
				channelId: opts.channel,
				mediaOfferId: opts.offer,
			};
			if (opts.source !== undefined) body.source = parseIntegerOption(opts.source, "--source");
			if (opts.after !== undefined) body.after = parseNumberOption(opts.after, "--after");
			if (opts.before !== undefined) body.before = parseNumberOption(opts.before, "--before");
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/analytics/media/detail",
				body,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("top-media")
		.description("Fetch top-performing Fansly creator media offers")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.option("--source <n>", "Traffic source filter")
		.option("--after <ms>", "Start timestamp in epoch milliseconds")
		.option("--before <ms>", "End timestamp in epoch milliseconds")
		.option("--limit <n>", "Maximum number of offers to return")
		.option("--sort-by <field>", "Sort metric field")
		.action(async (opts: FanslyTopMediaOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const body: Record<string, unknown> = { channelId: opts.channel };
			if (opts.source !== undefined) body.source = parseIntegerOption(opts.source, "--source");
			if (opts.after !== undefined) body.after = parseNumberOption(opts.after, "--after");
			if (opts.before !== undefined) body.before = parseNumberOption(opts.before, "--before");
			if (opts.limit !== undefined) body.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			if (opts.sortBy !== undefined) body.sortBy = opts.sortBy;
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/analytics/media/top",
				body,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("deleted-broadcast-stats")
		.description("Fetch statistics for deleted Fansly broadcast messages")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.option("--limit <n>", "Maximum rows to return")
		.option("--offset <n>", "Pagination offset")
		.option("--before <id>", "Cursor ID to paginate before")
		.action(async (opts: FanslyDeletedBroadcastStatsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const body: Record<string, unknown> = { channelId: opts.channel };
			if (opts.limit !== undefined) body.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			if (opts.offset !== undefined) body.offset = parseIntegerOption(opts.offset, "--offset");
			if (opts.before !== undefined) body.before = opts.before;
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/analytics/broadcast/deleted",
				body,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("purchase-history")
		.description("Fetch buyer purchase history for a Fansly media item or bundle")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.option("--media <id>", "Account media ID")
		.option("--bundle <id>", "Account media bundle ID")
		.option("--query <text>", "Filter buyers by username/display name")
		.option("--account-ids <csv>", "Comma-separated buyer account IDs to filter by")
		.option("--before <orderId>", "Cursor order ID to paginate before")
		.option("--limit <n>", "Maximum orders per page")
		.action(async (opts: FanslyPurchaseHistoryOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const body: Record<string, unknown> = { channelId: opts.channel };
			if (opts.media) body.accountMediaId = opts.media;
			if (opts.bundle) body.accountMediaBundleId = opts.bundle;
			if (opts.query) body.accountQuery = opts.query;
			if (opts.accountIds) {
				const accountIds = parseCsvList(opts.accountIds);
				if (accountIds.length > 0) body.accountIds = accountIds;
			}
			if (opts.before) body.before = opts.before;
			if (opts.limit !== undefined) body.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/media/purchase-history",
				body,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	fanslyCmd
		.command("media-permissions")
		.description("Update Fansly access permissions for an account media item or bundle")
		.requiredOption("--channel <id>", "Connected Fansly channel ID")
		.requiredOption("--id <offerId>", "Account media ID or media bundle ID")
		.requiredOption("--permissions <json>", "Inline rules such as [{\"price\":10}] or @file.json. [] clears access rules")
		.option("--offer-kind <kind>", "Target kind: media or bundle", "media")
		.option("--dry-run", "Preview the permissions payload without updating", false)
		.action(async (opts: FanslyMediaPermissionsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const parsedPermissions = parseJsonInput(opts.permissions, runtime.cwd, "--permissions");
			if (!Array.isArray(parsedPermissions)) {
				throw new CliError(
					"Expected a JSON array for --permissions.",
					EXIT_CODES.USAGE,
					"INVALID_JSON_ARRAY",
				);
			}
			const offerKind = opts.offerKind;
			if (offerKind !== "media" && offerKind !== "bundle") {
				throw new CliError("Use media or bundle for --offer-kind.", EXIT_CODES.USAGE, "INVALID_OFFER_KIND");
			}
			const body = {
				channelId: opts.channel,
				id: opts.id,
				offerKind,
				permissions: parsedPermissions,
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/fansly/media/permissions/update",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const auth = resolveAuth(runtime, globals);
			const response = await executeRawApiRequest({
				auth,
				method: "POST",
				path: "/api/v1/fansly/media/permissions/update",
				body,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});
}

function registerFanvueCommands(program: Command, runtime: CliRuntime): void {
	const fanvueCmd = program
		.command("fanvue")
		.description("Automate Fanvue creator profile, mass message broadcasts, and earnings");

	fanvueCmd
		.command("fans-insights")
		.description("Get insights for one Fanvue fan")
		.requiredOption("--channel <id>", "Connected Fanvue channel ID")
		.requiredOption("--creator <uuid>", "Creator user UUID")
		.requiredOption("--user <uuid>", "Fan user UUID")
		.action(async (opts: ChannelOnlyOptions & { creator: string; user: string }, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.fanvue.fansInsights({
				channelId: opts.channel, creatorUserUuid: opts.creator, userUuid: opts.user,
			});
			writeOutput(runtime, globals, response);
		});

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
		.requiredOption("--lists <ids>", "Comma-separated custom list UUIDs")
		.requiredOption("--channel <id>", "Connected Fanvue channel ID")
		.requiredOption("--text <text>", "Broadcast message text")
		.option("--price <cents>", "Fanvue price in integer cents")
		.option("--media <ids>", "Comma-separated Fanvue vault UUIDs")
		.option("--dry-run", "Preview the broadcast payload without sending", false)
		.action(async (opts: FanvueBroadcastOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const price = opts.price !== undefined ? parseNumberOption(opts.price, "--price") : undefined;
			const mediaIds = opts.media ? parseCsvList(opts.media) : undefined;

			const body: CreateBroadcast = {
    channelFilters:[{platform:"FANVUE",channelId:opts.channel,list:parseCsvList(opts.lists)}],
    message:opts.text,price,
    media:mediaIds?.map(id=>({item:{id,source:"FANVUE",sourceChannelId:opts.channel}})),
   };

   if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/broadcasts",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.broadcasts.create(body);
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
