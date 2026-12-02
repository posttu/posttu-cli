import { verifyWebhookSignature } from "@posttu/sdk";
import type { Command } from "commander";
import { writeOutput } from "../output";
import { parseNonNegativeIntegerOption, parseRawInput } from "../parsers";
import type { CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface WebhooksVerifyOptions {
	secret: string;
	id: string;
	timestamp: string;
	signature: string;
	payload: string;
	tolerance?: string;
}

export function registerWebhooksCommands(program: Command, runtime: CliRuntime): void {
	const webhooksCmd = program
		.command("webhooks")
		.description("Verify incoming Posttu / Svix webhook signatures");

	webhooksCmd
		.command("verify")
		.description("Verify an incoming Posttu webhook payload using Svix HMAC-SHA256")
		.requiredOption("--secret <secret>", "Webhook signing secret (e.g. whsec_...)")
		.requiredOption("--id <svix-id>", "Value of the svix-id header")
		.requiredOption("--timestamp <ts>", "Value of the svix-timestamp header (Unix seconds)")
		.requiredOption("--signature <sig>", "Value of the svix-signature header")
		.requiredOption("--payload <json|@file>", "Exact raw JSON payload string or @path/to/payload.json")
		.option(
			"--tolerance <seconds>",
			"Max timestamp skew in seconds (default: 300; set 0 to disable replay check)",
		)
		.action(async (opts: WebhooksVerifyOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const rawPayload = parseRawInput(opts.payload, runtime.cwd);
			const toleranceSeconds =
				opts.tolerance !== undefined
					? parseNonNegativeIntegerOption(opts.tolerance, "--tolerance")
					: undefined;

			const event = await verifyWebhookSignature<Record<string, unknown>>({
				payload: rawPayload,
				headers: {
					"svix-id": opts.id,
					"svix-timestamp": opts.timestamp,
					"svix-signature": opts.signature,
				},
				secret: opts.secret,
				...(toleranceSeconds !== undefined ? { toleranceSeconds } : {}),
			});

			const result = {
				valid: true,
				id: opts.id,
				timestamp: opts.timestamp,
				event,
			};

			writeOutput(
				runtime,
				globals,
				result,
				`Webhook signature verified (id: ${opts.id}, timestamp: ${opts.timestamp})`,
			);
		});
}
