import type { Command } from "commander";
import {
	clearConfig,
	createClientContext,
	getConfigPath,
	maskApiKey,
	normalizeBaseUrl,
	resolveAuth,
	saveConfig,
} from "../config";
import { writeOutput } from "../output";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface LoginOptions {
	key?: string;
	baseUrl?: string;
}

interface StatusOptions {
	verify?: boolean;
}

export function registerAuthCommands(program: Command, runtime: CliRuntime): void {
	const authCmd = program
		.command("auth")
		.description("Manage Posttu API key authentication and configuration");

	authCmd
		.command("login")
		.description("Save your Posttu API key securely (0600) to ~/.config/posttu/config.json")
		.requiredOption("--key <api-key>", "Posttu API key (from Dashboard -> Settings -> API Keys)")
		.option("--base-url <url>", "Custom Posttu API base URL (default: https://posttu.com)")
		.action((opts: LoginOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const key = opts.key?.trim();
			if (!key) {
				throw new CliError("API key must not be empty.", EXIT_CODES.USAGE, "INVALID_API_KEY");
			}

			const configPath = getConfigPath(runtime);
			const rawBaseUrl = opts.baseUrl ?? globals.baseUrl;
			const baseUrl = rawBaseUrl ? normalizeBaseUrl(rawBaseUrl) : undefined;

			saveConfig(configPath, {
				apiKey: key,
				...(baseUrl ? { baseUrl } : {}),
			});

			const result = {
				ok: true,
				authenticated: true,
				apiKey: maskApiKey(key),
				baseUrl: baseUrl ?? "https://posttu.com",
				configPath,
			};

			writeOutput(
				runtime,
				globals,
				result,
				`Saved Posttu credentials to ${configPath} (key: ${result.apiKey}, baseUrl: ${result.baseUrl})`,
			);
		});

	authCmd
		.command("status")
		.description("Show active Posttu API key source, base URL, and optionally verify connectivity")
		.option("--verify", "Verify the API key against the Posttu API", false)
		.action(async (opts: StatusOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const maskedKey = maskApiKey(auth.apiKey);

			let verified: boolean | undefined;
			if (opts.verify) {
				const { client } = createClientContext(runtime, globals);
				await client.posts.list({ limit: 1 });
				verified = true;
			}

			const result = {
				authenticated: Boolean(auth.apiKey),
				apiKey: maskedKey,
				apiKeySource: auth.apiKeySource,
				baseUrl: auth.baseUrl,
				baseUrlSource: auth.baseUrlSource,
				configPath: auth.configPath,
				...(verified !== undefined ? { verified } : {}),
			};

			const lines = [
				`Authenticated: ${result.authenticated ? "yes" : "no"}`,
				`API key: ${maskedKey ?? "(not set)"} (source: ${auth.apiKeySource})`,
				`Base URL: ${auth.baseUrl} (source: ${auth.baseUrlSource})`,
				`Config path: ${auth.configPath}`,
				...(verified !== undefined ? [`Verified: ${verified ? "ok" : "failed"}`] : []),
			];

			writeOutput(runtime, globals, result, lines.join("\n"));
		});

	authCmd
		.command("logout")
		.description("Remove saved credentials from ~/.config/posttu/config.json")
		.action((_opts: Record<string, unknown>, cmd: Command) => {
			const globals = readGlobals(cmd);
			const configPath = getConfigPath(runtime);
			const removed = clearConfig(configPath);
			const envActive = Boolean(runtime.env.POSTTU_API_KEY?.trim());

			const result = {
				ok: true,
				removed,
				configPath,
				envOverrideActive: envActive,
			};

			const message = removed
				? `Removed saved credentials from ${configPath}.${envActive ? " Note: POSTTU_API_KEY is still set in your environment." : ""}`
				: `No saved credentials found at ${configPath}.`;

			writeOutput(runtime, globals, result, message);
		});
}
