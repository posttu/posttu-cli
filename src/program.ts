import { registerTikTokCommands } from "./commands/tiktok";
import { registerBroadcastCommands } from "./commands/broadcasts";
import { homedir } from "node:os";
import { Command, CommanderError } from "commander";
import { registerApiCommands } from "./commands/api";
import { registerAuthCommands } from "./commands/auth";
import { registerAutomationsCommands } from "./commands/automations";
import { registerCalendarCommands } from "./commands/calendar";
import { registerClipperCommands } from "./commands/clipper";
import { registerCreatorCommands } from "./commands/creator";
import { registerInboxCommands } from "./commands/inbox";
import { registerListeningCommands } from "./commands/listening";
import { registerMcpCommands } from "./commands/mcp";
import { registerMediaCommands } from "./commands/media";
import { registerPostsCommands } from "./commands/posts";
import { registerRedgifsCommands } from "./commands/redgifs";
import { registerScrapeCommands } from "./commands/scrape";
import { registerWebhooksCommands } from "./commands/webhooks";
import { registerWorkflowsCommands } from "./commands/workflows";
import { handleCliError } from "./output";
import { parsePositiveIntegerOption } from "./parsers";
import {
	CLI_VERSION,
	EXIT_CODES,
	type CliRuntime,
	type ExitCode,
	type GlobalCliOptions,
} from "./types";

export function createDefaultRuntime(): CliRuntime {
	return {
		env: process.env,
		cwd: process.cwd(),
		homeDir: homedir(),
		isStdoutTty: Boolean(process.stdout.isTTY),
		streams: {
			stdout: (text: string): void => {
				process.stdout.write(text);
			},
			stderr: (text: string): void => {
				process.stderr.write(text);
			},
		},
	};
}

export function createProgram(runtime: CliRuntime): Command {
	const program = new Command();

	program
		.name("posttu")
		.description(
			"Posttu CLI — Clipper video editing, social media scheduling, OnlyFans/Fansly/Fanvue automation, unified inbox, scrapers, workflows, webhooks, and MCP setup",
		)
		.version(CLI_VERSION, "-v, --version", "Display the Posttu CLI version")
		.option("--json", "Emit machine-readable JSON output", false)
		.option("--pretty", "Pretty-print formatted output", false)
		.option("--api-key <key>", "Override Posttu API key for this invocation")
		.option("--base-url <url>", "Override Posttu API base URL (default: https://posttu.com)")
		.option(
			"--timeout <ms>",
			"Request timeout in milliseconds (default: 30000)",
			(value: string) => parsePositiveIntegerOption(value, "--timeout"),
		)
		.showHelpAfterError("(run with --help for usage details)")
		.configureHelp({ showGlobalOptions: true })
		.configureOutput({
			writeOut: (str: string): void => {
				runtime.streams.stdout(str);
			},
			writeErr: (str: string): void => {
				runtime.streams.stderr(str);
			},
		})
		.exitOverride();

	registerAuthCommands(program, runtime);
	registerPostsCommands(program, runtime);
	registerMediaCommands(program, runtime);
	registerClipperCommands(program, runtime);
	registerBroadcastCommands(program, runtime);
	registerCalendarCommands(program, runtime);
	registerInboxCommands(program, runtime);
	registerListeningCommands(program, runtime);
	registerAutomationsCommands(program, runtime);
	registerWorkflowsCommands(program, runtime);
	registerCreatorCommands(program, runtime);
	registerRedgifsCommands(program, runtime);
	registerTikTokCommands(program, runtime);
	registerScrapeCommands(program, runtime);
	registerApiCommands(program, runtime);
	registerMcpCommands(program, runtime);
	registerWebhooksCommands(program, runtime);

	return program;
}

function hasJsonFlag(argv: readonly string[]): boolean {
	return argv.includes("--json");
}

function hasPrettyFlag(argv: readonly string[]): boolean {
	return argv.includes("--pretty");
}

/**
 * Executes the Posttu CLI against a given argv slice and runtime environment.
 * Returns a semantic process exit code without calling `process.exit()`.
 */
export async function runCli(
	argv: readonly string[],
	runtime: CliRuntime = createDefaultRuntime(),
): Promise<ExitCode> {
	const jsonMode = hasJsonFlag(argv);
	const prettyMode = hasPrettyFlag(argv);
	let bufferedCommanderErr = "";

	const effectiveRuntime: CliRuntime = jsonMode
		? {
				...runtime,
				streams: {
					stdout: runtime.streams.stdout,
					stderr: (text: string): void => {
						bufferedCommanderErr += text;
					},
				},
			}
		: runtime;

	const program = createProgram(effectiveRuntime);

	try {
		await program.parseAsync(["node", "posttu", ...argv]);
		if (jsonMode && bufferedCommanderErr) {
			runtime.streams.stderr(bufferedCommanderErr);
		}
		return EXIT_CODES.SUCCESS;
	} catch (error: unknown) {
		if (error instanceof CommanderError) {
			if (error.exitCode === 0) {
				return EXIT_CODES.SUCCESS;
			}
			if (jsonMode) {
				const payload = {
					ok: false,
					error: {
						name: "CliUsageError",
						code: error.code,
						message: error.message.replace(/^error:\s*/i, ""),
					},
				};
				runtime.streams.stderr(`${JSON.stringify(payload, null, prettyMode ? 2 : 0)}\n`);
			}
			return EXIT_CODES.USAGE;
		}

		const fallbackGlobals: GlobalCliOptions = {
			json: jsonMode,
			pretty: prettyMode,
		};
		return handleCliError(runtime, fallbackGlobals, error);
	}
}
