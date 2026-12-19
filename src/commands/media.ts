import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { randomUUID } from "node:crypto";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import type { CliRuntime } from "../types";
import { readGlobals } from "./helpers";

export function registerMediaCommands(program: Command, runtime: CliRuntime) {
	const media = program.command("media").description("Upload and verify workspace media");
	media.command("status <id>").action(async (id: string, _opts: unknown, cmd: Command) => {
		const globals = readGlobals(cmd);
		writeOutput(runtime, globals, await createClientContext(runtime, globals).client.media.status(id));
	});
	media
		.command("finalize <ids>")
		.option("--dry-run")
		.action(async (ids: string, opts: { dryRun?: boolean }, cmd: Command) => {
			const globals = readGlobals(cmd);
			const body = { mediaIds: ids.split(",").map((id) => id.trim()) };
			if (opts.dryRun)
				return writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/v1/media/finalize",
					baseUrl: resolveAuth(runtime, globals).baseUrl,
					body,
				});
			writeOutput(runtime, globals, await createClientContext(runtime, globals).client.media.finalize(body));
		});
	media
		.command("upload <file>")
		.requiredOption("--type <mime>", "File MIME type")
		.option("--nsfw", "Mark this file as 18+ in the media library")
		.option("--dry-run")
		.action(async (file: string, opts: { type: string; nsfw?: boolean; dryRun?: boolean }, cmd: Command) => {
			const globals = readGlobals(cmd);
			const input = {
				filename: basename(file),
				extension: extname(file).slice(1),
				contentType: opts.type,
				sessionId: randomUUID(),
				...(opts.nsfw ? { meta: { isNsfw: true } } : {}),
			};
			const bytes = (await stat(file)).size;
			if (opts.dryRun)
				return writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: "/api/media/upload",
					baseUrl: resolveAuth(runtime, globals).baseUrl,
					body: { ...input, bytes },
				});
			const blob = new Blob([new Uint8Array(await readFile(file))], { type: opts.type });
			writeOutput(
				runtime,
				globals,
				await createClientContext(runtime, globals).client.uploadMedia(blob, input),
			);
		});
}
