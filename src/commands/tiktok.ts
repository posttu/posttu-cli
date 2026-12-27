import { type Command, Option } from "commander";
import { resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { rawTransport, executeRawApiRequest } from "../raw-http";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

type MusicOptions = {
	channel: string;
	countryCode?: string;
	genre?: string;
	dateRange?: string;
	q?: string;
	limit?: number;
	offset?: number;
	trackId?: string;
	url?: string;
	dryRun?: boolean;
};

function integer(value: string): number {
	if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
		throw new CliError("Expected a non-negative integer.", EXIT_CODES.USAGE, "INVALID_INTEGER");
	return Number(value);
}

export function registerTikTokCommands(program: Command, runtime: CliRuntime): void {
	const music = program.command("tiktok").description("Connected TikTok account")
		.command("music").description("Find commercial tracks and clips");
	for (const action of ["trending", "search", "details", "resolve-url", "videos"]) {
		const command = music.command(action)
			.requiredOption("--channel <id>", "Connected TikTok channel")
			.option("--country-code <code>", "Two-letter region (default US)")
			.option("--dry-run", "Preview without sending");
		if (action === "trending" || action === "search") {
			command.option("--genre <genre>", "TikTok genre, such as POP")
				.option("--limit <n>", "Page size (1–50)", integer)
				.option("--offset <n>", "Result offset", integer);
			if (action === "trending")
				command.addOption(new Option("--date-range <range>", "Chart window").choices(["1DAY", "7DAY", "30DAY", "90DAY"]));
			else command.option("--q <query>", "Title or artist");
		} else if (action === "resolve-url") command.requiredOption("--url <url>", "Full TikTok sound URL");
		else command.requiredOption("--track-id <id>", "Commercial track ID");
		command.action(async (opts: MusicOptions, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const path = "/api/v1/tiktok/music/" + action;
			const { channel, dryRun, ...params } = opts;
			const body = { channelId: channel, ...params };
			if (dryRun) {
				writeDryRun(runtime, globals, {dryRun, method: "POST", path, baseUrl: auth.baseUrl, body});
				return;
			}
			writeOutput(runtime, globals, await executeRawApiRequest({
				auth, method: "POST", path, body, timeoutMs: globals.timeout ?? 30000, ...rawTransport(runtime, globals),
			}));
		});
	}
}
