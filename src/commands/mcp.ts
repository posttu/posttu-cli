import type { Command } from "commander";
import { resolveAuth } from "../config";
import { buildMcpConfig, SUPPORTED_MCP_CLIENTS } from "../mcp";
import { writeOutput } from "../output";
import type { CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface McpConfigOptions {
	client: string;
	key?: string;
	includeKey?: boolean;
	format?: string;
	profile?: string;
}

export function registerMcpCommands(program: Command, runtime: CliRuntime): void {
	const mcpCmd = program
		.command("mcp")
		.description("Generate Model Context Protocol (MCP) server configs for AI clients");

	mcpCmd
		.command("config")
		.description("Create a configuration for the Full or Simple Posttu MCP server")
		.requiredOption(
			"--client <client>",
			`Target MCP client (${SUPPORTED_MCP_CLIENTS.join("|")})`,
		)
		.option("--profile <profile>", "Choose full or simple", "full")
		.option("--key <api-key>", "Explicit API key to embed in the generated config")
		.option(
			"--include-key",
			"Embed your active configured/env Posttu API key instead of a placeholder",
			false,
		)
		.option("--format <format>", "Client format. toml exports Codex settings. Use --json for machine-readable output.")
		.action((opts: McpConfigOptions, cmd: Command): void => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);

			const apiKeyToEmbed = opts.key?.trim() || (opts.includeKey ? auth.apiKey : undefined);
			const result = buildMcpConfig({
				client: opts.client,
				baseUrl: auth.baseUrl,
				apiKey: apiKeyToEmbed,
				format: opts.format,
				profile: opts.profile,
			});

			if (globals.json) {
				writeOutput(runtime, globals, result);
				return;
			}

			const lines = [
				`# Posttu MCP config for ${result.client} (${result.targetFile})`,
				result.rendered,
			];
			if (result.cliCommand) {
				lines.push("", "# Or add directly via CLI:", result.cliCommand);
			}
			writeOutput(runtime, globals, result, lines.join("\n"));
		});
}
