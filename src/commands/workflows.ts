import type { PosttuPaths, TestWorkflowRun } from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext, resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { parseJsonObjectInput, parsePositiveIntegerOption } from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

const WORKFLOW_RUN_STATUSES = [
	"PENDING",
	"RUNNING",
	"COMPLETED",
	"FAILED",
	"PAUSED",
	"CANCELED",
] as const;

type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

interface WorkflowsListOptions {
	limit?: string;
	cursor?: string;
	active?: boolean;
	inactive?: boolean;
}

interface WorkflowsTriggerOptions {
	data?: string;
	dryRun?: boolean;
}

interface WorkflowsRunsOptions {
	limit?: string;
	cursor?: string;
	status?: string;
}

export function registerWorkflowsCommands(program: Command, runtime: CliRuntime): void {
	const workflowsCmd = program
		.command("workflows")
		.description("List, inspect, trigger, and audit Posttu automation workflows");

	workflowsCmd
		.command("list")
		.description("List workspace automation workflows")
		.option("--limit <n>", "Maximum number of workflows to return")
		.option("--cursor <cursor>", "Pagination cursor")
		.option("--active", "Only return active workflows", false)
		.option("--inactive", "Only return inactive/draft workflows", false)
		.action(async (opts: WorkflowsListOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			if (opts.active && opts.inactive) {
				throw new CliError(
					"Cannot pass both --active and --inactive together.",
					EXIT_CODES.USAGE,
					"CONFLICTING_OPTIONS",
				);
			}

			const { client } = createClientContext(runtime, globals);
			const query: NonNullable<PosttuPaths["GET /api/v1/workflow"]["query"]> = {};
			if (opts.limit !== undefined) {
				query.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			}
			if (opts.cursor) query.cursor = opts.cursor;
			if (opts.active) query.isActive = true;
			if (opts.inactive) query.isActive = false;

			const response = await client.workflows.list(query);
			writeOutput(runtime, globals, response);
		});

	workflowsCmd
		.command("get <id>")
		.description("Get details, steps, and recent runs for a workflow")
		.action(async (id: string, _opts: Record<string, unknown>, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			const response = await client.workflows.get(id);
			writeOutput(runtime, globals, response);
		});

	workflowsCmd
		.command("webhook <id>")
		.description("Read the private trigger URL without invoking the workflow")
		.action(async (id: string, _opts: Record<string, unknown>, cmd: Command): Promise<void> => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);
			writeOutput(runtime, globals, await client.workflows.getWebhook(id));
		});

	workflowsCmd
		.command("trigger <id>")
		.description("Run live draft actions. Use --dry-run to preview. Check data.runId for completion.")
		.option("--data <json|@file>", "Trigger payload JSON string or @path/to/payload.json")
		.option("--dry-run", "Preview the trigger request without running the workflow", false)
		.action(async (id: string, opts: WorkflowsTriggerOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const triggerPayload = opts.data
				? parseJsonObjectInput(opts.data, runtime.cwd, "--data")
				: undefined;

			const body: TestWorkflowRun = {
				workflowId: id,
				...(triggerPayload ? { triggerPayload } : {}),
			};

			if (opts.dryRun) {
				const auth = resolveAuth(runtime, globals);
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "POST",
					path: `/api/v1/workflow/${encodeURIComponent(id)}/test`,
					baseUrl: auth.baseUrl,
					body,
				});
				return;
			}

			const { client } = createClientContext(runtime, globals);
			const response = await client.workflows.test(id, body);
			writeOutput(runtime, globals, response);
		});

	workflowsCmd
		.command("runs <id>")
		.description("List execution history runs for a workflow")
		.option("--limit <n>", "Maximum number of runs to return")
		.option("--cursor <cursor>", "Pagination cursor")
		.option("--status <status>", `Filter by status (${WORKFLOW_RUN_STATUSES.join("|")})`)
		.action(async (id: string, opts: WorkflowsRunsOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);

			const query: NonNullable<PosttuPaths["GET /api/v1/workflow/{id}/runs"]["query"]> = {};
			if (opts.limit !== undefined) {
				query.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			}
			if (opts.cursor) query.cursor = opts.cursor;
			if (opts.status) {
				const upper = opts.status.trim().toUpperCase();
				if (!(WORKFLOW_RUN_STATUSES as readonly string[]).includes(upper)) {
					throw new CliError(
						`Invalid run status "${opts.status}". Expected one of: ${WORKFLOW_RUN_STATUSES.join(", ")}.`,
						EXIT_CODES.USAGE,
						"INVALID_STATUS",
					);
				}
				query.status = upper as WorkflowRunStatus;
			}

			const response = await client.workflows.listRuns(id, query);
			writeOutput(runtime, globals, response);
		});
}
