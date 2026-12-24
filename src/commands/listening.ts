import type { CreateKeywordInput, UpdateKeywordInput, PosttuPaths } from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { parseCsvList, parsePositiveIntegerOption } from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

const LISTENING_PLATFORMS = [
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

type ListeningPlatform = CreateKeywordInput["platforms"][number];

const DEFAULT_LISTENING_PLATFORMS: ListeningPlatform[] = ["TWITTER", "REDDIT", "INSTAGRAM"];

interface ListeningAddOptions {
	keyword: string;
	name?: string;
	platforms?: string;
	negative?: string;
	color?: string;
	dryRun?: boolean;
}

interface ListeningAnalyticsOptions {
	days?: string;
	keywordId?: string;
	platform?: string;
}

function parseListeningPlatform(raw: string): ListeningPlatform {
	const upper = raw.trim().toUpperCase();
	if ((LISTENING_PLATFORMS as readonly string[]).includes(upper)) {
		return upper as ListeningPlatform;
	}
	throw new CliError(
		`Unsupported listening platform "${raw}". Expected one of: ${LISTENING_PLATFORMS.join(", ")}.`,
		EXIT_CODES.USAGE,
		"INVALID_PLATFORM",
	);
}

export function registerListeningCommands(program: Command, runtime: CliRuntime): void {
	const listeningCmd = program
		.command("listening")
		.description("Manage social listening keywords and retrieve mention analytics");

	listeningCmd
		.command("keywords")
		.description("List all tracked social listening keywords")
		.action(async (_opts: Record<string, unknown>, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.listening.listKeywords();
			writeOutput(runtime, globals, response);
		});

	listeningCmd
		.command("get <id>")
		.description("Inspect a tracked keyword")
		.action(async (id: string, _opts: Record<string, unknown>, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			writeOutput(runtime, globals, await client.listening.getKeyword(id));
		});

	listeningCmd
		.command("update <id>")
		.description("Edit or pause a tracked keyword")
		.option("--keyword <query>", "New search query")
		.option("--name <label>", "New display name")
		.option("--platforms <list>", "Comma-separated platforms")
		.option("--negative <words>", "Comma-separated exclusions, or an empty string to clear")
		.option("--color <hex>", "New badge color")
		.option("--pause", "Pause monitoring")
		.option("--resume", "Resume monitoring")
		.option("--dry-run", "Preview the update")
		.action(async (id: string, opts: Partial<ListeningAddOptions> & { pause?: boolean; resume?: boolean }, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			if (opts.pause && opts.resume) {
				throw new CliError("Choose either --pause or --resume.", EXIT_CODES.USAGE, "CONFLICTING_OPTIONS");
			}
			const body: UpdateKeywordInput = {};
			if (opts.pause || opts.resume) body.isActive = Boolean(opts.resume);
			if (opts.keyword) body.query = opts.keyword.trim();
			if (opts.name) body.name = opts.name.trim();
			if (opts.platforms) body.platforms = parseCsvList(opts.platforms).map(parseListeningPlatform);
			if (opts.negative !== undefined) body.negativeKeywords = parseCsvList(opts.negative);
			if (opts.color) body.color = opts.color;
			if (!Object.keys(body).length) {
				throw new CliError("Provide at least one change.", EXIT_CODES.USAGE, "MISSING_UPDATE");
			}
			if (opts.dryRun) {
				writeDryRun(runtime, globals, {
					dryRun: true, method: "PATCH", path: "/api/v1/inbox/listening/keywords/" + encodeURIComponent(id),
					baseUrl: resolveAuth(runtime, globals).baseUrl, body,
				});
				return;
			}
			const { client } = createClientContext(runtime, globals);
			writeOutput(runtime, globals, await client.listening.updateKeyword(id, body));
		});

	listeningCmd
		.command("delete <id>")
		.description("Delete a tracked keyword")
		.option("--dry-run", "Preview the deletion")
		.action(async (id: string, opts: { dryRun?: boolean }, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			if (opts.dryRun) {
				writeDryRun(runtime, globals, {
					dryRun: true, method: "DELETE", path: "/api/v1/inbox/listening/keywords/" + encodeURIComponent(id),
					baseUrl: resolveAuth(runtime, globals).baseUrl,
				});
				return;
			}
			const { client } = createClientContext(runtime, globals);
			writeOutput(runtime, globals, await client.listening.deleteKeyword(id));
		});

	listeningCmd
		.command("add")
		.description("Add a new tracked keyword for social listening")
		.requiredOption("--keyword <query>", "Keyword or boolean query to monitor")
		.option("--name <label>", "Display name for the tracked keyword (defaults to --keyword)")
		.option(
			"--platforms <list>",
			"Comma-separated platforms (default: TWITTER,REDDIT,INSTAGRAM)",
		)
		.option("--negative <words>", "Comma-separated negative keywords to exclude")
		.option("--color <hex>", "Optional badge hex color (e.g. #6366f1)")
		.option("--dry-run", "Preview the request without creating the keyword", false)
		.action(async (opts: ListeningAddOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const platforms: ListeningPlatform[] = opts.platforms
				? parseCsvList(opts.platforms).map(parseListeningPlatform)
				: [...DEFAULT_LISTENING_PLATFORMS];

			if (platforms.length === 0) {
				throw new CliError(
					"At least one platform must be specified via --platforms.",
					EXIT_CODES.USAGE,
					"MISSING_PLATFORMS",
				);
			}

			const negativeKeywords = opts.negative ? parseCsvList(opts.negative) : undefined;
			const body: CreateKeywordInput = {
				name: opts.name?.trim() || opts.keyword.trim(),
				query: opts.keyword.trim(),
				platforms,
				...(negativeKeywords && negativeKeywords.length > 0 ? { negativeKeywords } : {}),
				...(opts.color ? { color: opts.color } : {}),
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/inbox/listening/keywords",
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.listening.createKeyword(body);
			writeOutput(runtime, globals, response);
		});

	listeningCmd
		.command("analytics")
		.description("Fetch aggregated social listening mention metrics and sentiment")
		.option("--days <n>", "Lookback window in days (e.g. 7, 30)")
		.option("--keyword-id <id>", "Filter analytics to a single tracked keyword ID")
		.option("--platform <platform>", "Filter analytics to a single platform")
		.action(async (opts: ListeningAnalyticsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);

			const query: NonNullable<PosttuPaths["GET /api/v1/inbox/listening/analytics"]["query"]> = {};
			if (opts.days !== undefined) {
				query.days = parsePositiveIntegerOption(opts.days, "--days");
			}
			if (opts.keywordId) query.keywordId = opts.keywordId;
			if (opts.platform) query.platform = parseListeningPlatform(opts.platform);

			const response = await client.listening.analytics(query);
			writeOutput(runtime, globals, response);
		});
}
