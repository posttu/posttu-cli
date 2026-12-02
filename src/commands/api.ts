import type { Command } from "commander";
import { resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import {
	collectRepeatable,
	normalizeApiPath,
	parseHeaderPairs,
	parseJsonInput,
	parseKeyValuePairs,
} from "../parsers";
import { executeRawApiRequest, parseHttpMethod } from "../raw-http";
import type { CliRuntime } from "../types";
import { readGlobals } from "./helpers";

const DEFAULT_TIMEOUT_MS = 30_000;

interface ApiCommandOptions {
	data?: string;
	query: string[];
	header: string[];
	dryRun?: boolean;
}

export function registerApiCommands(program: Command, runtime: CliRuntime): void {
	program
		.command("api <method> <path>")
		.description(
			"Execute a raw authenticated request against any of the 677 Posttu /api/v1/* endpoints",
		)
		.option("--data <json|@file>", "JSON request body or @path/to/body.json")
		.option("--query <key=value>", "Repeatable query string parameter", collectRepeatable, [])
		.option("--header <Name:Value>", "Repeatable custom request header", collectRepeatable, [])
		.option("--dry-run", "Preview the HTTP request without sending it", false)
		.action(async (rawMethod: string, rawPath: string, opts: ApiCommandOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const method = parseHttpMethod(rawMethod);
			const path = normalizeApiPath(rawPath);
			const query = parseKeyValuePairs(opts.query, "--query");
			const headers = parseHeaderPairs(opts.header);
			const body =
				opts.data !== undefined ? parseJsonInput(opts.data, runtime.cwd, "--data") : undefined;
			const auth = resolveAuth(runtime, globals);

			if (opts.dryRun) {
				writeDryRun(runtime, globals, {
					dryRun: true,
					method,
					path,
					baseUrl: auth.baseUrl,
					...(Object.keys(query).length > 0 ? { query } : {}),
					...(body !== undefined ? { body } : {}),
					...(Object.keys(headers).length > 0 ? { headers } : {}),
				});
				return;
			}

			const response = await executeRawApiRequest({
				auth,
				method,
				path,
				query: Object.keys(query).length > 0 ? query : undefined,
				body,
				headers: Object.keys(headers).length > 0 ? headers : undefined,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				fetchImpl: runtime.fetch,
			});

			writeOutput(runtime, globals, response);
		});
}
