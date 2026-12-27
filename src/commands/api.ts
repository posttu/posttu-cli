import type { Command } from "commander";
import { resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import {
	collectRepeatable,
	normalizeApiPath,
	parseHeaderPairs,
	parseJsonInput,
	parseKeyValuePairs,
	parseQueryPairs,
} from "../parsers";
import { rawTransport, executeRawApiRequest, parseHttpMethod } from "../raw-http";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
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
			"Execute a raw authenticated request against any Posttu /api/v1/* endpoint",
		)
		.option("--data <json|@file>", "JSON request body or @path/to/body.json")
		.option("--query <key=value>", "Repeatable query string parameter", collectRepeatable, [])
		.option("--header <Name:Value>", "Repeatable custom request header", collectRepeatable, [])
		.option("--dry-run", "Preview the HTTP request without sending it", false)
		.action(async (rawMethod: string, rawPath: string, opts: ApiCommandOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const method = parseHttpMethod(rawMethod);
			const path = normalizeApiPath(rawPath);
			if (method === "GET" && opts.data !== undefined) {
				throw new CliError("GET requests require --query key=value instead of --data.", EXIT_CODES.USAGE, "GET_BODY");
			}
			const query = method === "GET" ? parseQueryPairs(opts.query) : parseKeyValuePairs(opts.query, "--query");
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
				...rawTransport(runtime, globals),
			});

			writeOutput(runtime, globals, response);
		});
}
