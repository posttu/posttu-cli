import type { RedgifsListPostsInput } from "@posttu/sdk";
import { type Command, Option } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { parsePositiveIntegerOption } from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

const orders = ["new", "old", "recent", "best", "trending", "oldest"] as const satisfies readonly NonNullable<RedgifsListPostsInput["order"]>[];

interface ListOptions {
	channel: string;
	order?: RedgifsListPostsInput["order"];
	type?: RedgifsListPostsInput["type"];
	limit?: string;
	cursor?: string;
	dryRun?: boolean;
}

function pageNumber(value: string, option: string): number {
	const parsed = parsePositiveIntegerOption(value, option);
	if (!Number.isSafeInteger(parsed) || String(parsed) !== value) {
		throw new CliError(`Invalid page value for ${option}.`, EXIT_CODES.USAGE, "INVALID_INTEGER");
	}
	return parsed;
}

export function registerRedgifsCommands(program: Command, runtime: CliRuntime): void {
	const redgifs = program.command("redgifs").description("Read a connected RedGifs account");
	const posts = redgifs.command("posts").description("Inspect RedGifs clips");

	posts.command("list")
		.description("List clips from a connected RedGifs channel")
		.requiredOption("--channel <id>", "RedGifs channel ID")
		.addOption(new Option("--order <order>", "Clip order (default: new)").choices(orders))
		.addOption(new Option("--type <type>", "GIFs (g, default) or images (i)").choices(["g", "i"]))
		.option("--limit <n>", "Clips per page (default: 10)")
		.option("--cursor <page>", "Use data.nextCursor with the same order, type and limit")
		.option("--dry-run", "Show the request without sending it")
		.action(async (opts: ListOptions, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			const body: RedgifsListPostsInput = { channelId: opts.channel };
			if (opts.order) body.order = opts.order;
			if (opts.type) body.type = opts.type;
			if (opts.limit !== undefined) body.limit = pageNumber(opts.limit, "--limit");
			if (opts.cursor !== undefined) body.cursor = String(pageNumber(opts.cursor, "--cursor"));

			if (opts.dryRun) {
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/redgifs/posts/list",
					baseUrl: resolveAuth(runtime, globals).baseUrl,
					body,
				});
				return;
			}
			const { client } = createClientContext(runtime, globals);
			writeOutput(runtime, globals, await client.redgifs.postsList(body));
		});
}
