import { createClientContext, resolveAuth } from "../config";
import { verifyWebhookSignature, type WebhooksNamespace } from "@posttu/sdk";
import type { Command } from "commander";
import { writeDryRun, writeOutput } from "../output";
import {
	parseCsvList,
	parsePositiveIntegerOption,
	parseNonNegativeIntegerOption,
	parseRawInput,
} from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

type EventList = Parameters<WebhooksNamespace["create"]>[0]["events"];
function parseEvents(csv: string): EventList {
	const events = parseCsvList(csv);
	if (!events.length || new Set(events).size !== events.length)
		throw new CliError(
			"Provide a nonempty list of unique event names.",
			EXIT_CODES.USAGE,
			"INVALID_EVENTS",
		);
	return events as EventList;
}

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
		.description("Manage workspace subscriptions and verify incoming signatures");

	webhooksCmd
		.command("messages")
		.description("List recent webhook payloads")
		.requiredOption("--event <name>")
		.option("--limit <number>")
		.action(async (opts: { event: string; limit?: string }, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			const names = parseEvents(opts.event);
			if (names.length !== 1 || !names[0])
				throw new CliError("Choose one event.", EXIT_CODES.USAGE, "INVALID_EVENTS");
			writeOutput(
				runtime,
				globals,
				await createClientContext(runtime, globals).client.webhooks.messages({
					event: names[0],
					limit: opts.limit ? parsePositiveIntegerOption(opts.limit, "--limit") : undefined,
				}),
			);
		});
	webhooksCmd
		.command("events")
		.description("List available delivery events")
		.action(async (_opts: unknown, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			writeOutput(
				runtime,
				globals,
				await createClientContext(runtime, globals).client.webhooks.events(),
			);
		});
	webhooksCmd
		.command("list")
		.description("List workspace subscriptions")
		.option("--cursor <cursor>")
		.option("--limit <number>")
		.action(async (opts: { cursor?: string; limit?: string }, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			writeOutput(
				runtime,
				globals,
				await createClientContext(runtime, globals).client.webhooks.list({
					cursor: opts.cursor,
					limit: opts.limit ? parsePositiveIntegerOption(opts.limit, "--limit") : undefined,
				}),
			);
		});
	webhooksCmd
		.command("get <id>")
		.description("Read one subscription")
		.action(async (id: string, _opts: unknown, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			writeOutput(runtime, globals, await createClientContext(runtime, globals).client.webhooks.get(id));
		});
	webhooksCmd
		.command("create")
		.description("Subscribe an HTTPS receiver to workspace events")
		.requiredOption("--url <url>")
		.requiredOption("--events <csv>")
		.option("--description <text>")
		.option("--dry-run")
		.action(
			async (
				opts: { url: string; events: string; description?: string; dryRun?: boolean },
				cmd: Command,
			): Promise<void> => {
				const globals = readGlobals(cmd);
				const body = { url: opts.url, events: parseEvents(opts.events), description: opts.description };
				if (opts.dryRun)
					return writeDryRun(runtime, globals, {
						dryRun: true,
						method: "POST",
						path: "/api/v1/webhooks",
						body,
						baseUrl: resolveAuth(runtime, globals).baseUrl,
					});
				writeOutput(
					runtime,
					globals,
					await createClientContext(runtime, globals).client.webhooks.create(body, { maxRetries: 0 }),
				);
			},
		);
	webhooksCmd
		.command("update <id>")
		.description("Change filters, description or delivery status")
		.option("--events <csv>")
		.option("--description <text>")
		.option("--pause")
		.option("--resume")
		.option("--dry-run")
		.action(
			async (
				id: string,
				opts: {
					events?: string;
					description?: string;
					pause?: boolean;
					resume?: boolean;
					dryRun?: boolean;
				},
				cmd: Command,
			): Promise<void> => {
				const globals = readGlobals(cmd);
				if (
					(opts.pause && opts.resume) ||
					(!opts.pause && !opts.resume && opts.events === undefined && opts.description === undefined)
				)
					throw new CliError(
						"Choose at least one change and only one delivery status.",
						EXIT_CODES.USAGE,
						"INVALID_OPTIONS",
					);
				const body = {
					events: opts.events === undefined ? undefined : parseEvents(opts.events),
					description: opts.description,
					disabled: opts.pause ? true : opts.resume ? false : undefined,
				};
				if (opts.dryRun)
					return writeDryRun(runtime, globals, {
						dryRun: true,
						method: "PATCH",
						path: "/api/v1/webhooks/" + encodeURIComponent(id),
						body,
						baseUrl: resolveAuth(runtime, globals).baseUrl,
					});
				writeOutput(
					runtime,
					globals,
					await createClientContext(runtime, globals).client.webhooks.update(id, body),
				);
			},
		);
	webhooksCmd
		.command("delete <id>")
		.description("Remove one workspace subscription")
		.option("--dry-run")
		.action(async (id: string, opts: { dryRun?: boolean }, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			if (opts.dryRun)
				return writeDryRun(runtime, globals, {
					dryRun: true,
					method: "DELETE",
					path: "/api/v1/webhooks/" + encodeURIComponent(id),
					baseUrl: resolveAuth(runtime, globals).baseUrl,
				});
			writeOutput(
				runtime,
				globals,
				await createClientContext(runtime, globals).client.webhooks.delete(id),
			);
		});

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
