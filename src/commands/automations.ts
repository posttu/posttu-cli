import type { Command } from "commander";
import { resolveAuth } from "../config";
import { writeDryRun, writeOutput } from "../output";
import { collectRepeatable, parseJsonObjectInput } from "../parsers";
import { rawTransport, executeRawApiRequest } from "../raw-http";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

const DEFAULT_TIMEOUT_MS = 30_000;
const VALID_SCOPES = new Set(["GLOBAL", "CHANNEL", "POST"]);

function validateScope(raw: string | undefined): "GLOBAL" | "CHANNEL" | "POST" | undefined {
	if (!raw) return undefined;
	const upper = raw.trim().toUpperCase();
	if (!VALID_SCOPES.has(upper)) {
		throw new CliError(
			`Invalid --scope "${raw}". Expected GLOBAL, CHANNEL, or POST.`,
			EXIT_CODES.USAGE,
			"INVALID_SCOPE",
		);
	}
	return upper as "GLOBAL" | "CHANNEL" | "POST";
}

export function registerAutomationsCommands(
	program: Command,
	runtime: CliRuntime,
): void {
	const cmdGroup = program
		.command("automations")
		.description(
			"Manage Posttu Simple Automations (Auto-Plug, Comment-to-DM, Auto-Repost, Moderation, and DAG migration)",
		);

	cmdGroup
		.command("templates")
		.description("List ready-made Simple Automation templates")
		.option("--platforms <csv>", "Match any platform (CSV). Use TWITTER for X. TWITTER, INSTAGRAM, REDDIT, ONLYFANS, FANSLY, TIKTOK, REDGIFS, YOUTUBE, SNAPCHAT, BLUESKY, THREADS, LINKEDIN, FACEBOOK, PINTEREST, MESSENGER, SLACK, TELEGRAM, DISCORD, GOOGLE_BUSINESS, MASTODON, FANVUE, HACKERNEWS, SUBSTACK")
		.option(
			"--category <category>",
			"Filter by category (auto_plug, comment_to_dm, auto_repost, auto_repurpose, auto_moderate, auto_cleanup)",
		)
		.option("--triggers <csv>", "Match any trigger (CSV). rss, post_metrics, new_comment, new_mention, new_dm, post_published, channel_metrics, post_failed, onlyfans.subscriptions.new, onlyfans.subscriptions.renewed, onlyfans.messages.ppv.unlocked")
		.option("--dry-run", "Show the request without contacting Posttu")
		.action(
			async (
				opts: { platforms?: string; category?: string; triggers?: string; dryRun?: boolean },
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);
				const auth = resolveAuth(runtime, globals);
				const query: Record<string, string> = {};
				if (opts.platforms) query.platforms = opts.platforms;
				if (opts.category) query.category = opts.category;
				if (opts.triggers) query.triggers = opts.triggers;
				if (opts.dryRun) {
					writeDryRun(runtime, globals, {
						dryRun: true, method: "GET", path: "/api/v1/automations/templates", baseUrl: auth.baseUrl, query,
					});
					return;
				}

				const response = await executeRawApiRequest({
					auth,
					method: "GET",
					path: "/api/v1/automations/templates",
					query: Object.keys(query).length > 0 ? query : undefined,
					timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
					...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			},
		);

	cmdGroup
		.command("list")
		.description("List Simple Automations in the workspace")
		.option("--scope <scope>", "Filter by scope (GLOBAL, CHANNEL, POST)")
		.option("--channel <channelId>", "Filter by linked channel ID")
		.option("--post <postId>", "Filter by linked post ID")
		.option("--include-completed", "Include completed/expired one-off post rules", false)
		.option("--reusable", "Only return reusable rules (exclude one-off rules)", false)
		.action(
			async (
				opts: {
					scope?: string;
					channel?: string;
					post?: string;
					includeCompleted?: boolean;
					reusable?: boolean;
				},
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);
				const auth = resolveAuth(runtime, globals);
				const scope = validateScope(opts.scope);
				const query: Record<string, string> = {};
				if (scope) query.scope = scope;
				if (opts.channel) query.channelId = opts.channel;
				if (opts.post) query.postId = opts.post;
				if (opts.includeCompleted) query.includeCompleted = "true";
				if (opts.reusable) query.onlyReusable = "true";

				const response = await executeRawApiRequest({
					auth,
					method: "GET",
					path: "/api/v1/automations",
					query: Object.keys(query).length > 0 ? query : undefined,
					timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
					...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			},
		);

	cmdGroup
		.command("get <id>")
		.description("Get rules, linked channels/posts, and recent runs for a Simple Automation")
		.action(async (id: string, _opts: Record<string, unknown>, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const response = await executeRawApiRequest({
				auth,
				method: "GET",
				path: `/api/v1/automations/${encodeURIComponent(id)}`,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});

	cmdGroup
		.command("create")
		.description("Create a Simple Automation from a template or custom JSON config")
		.requiredOption("--name <name>", "Automation display name")
		.option("--description <text>", "Optional description")
		.option("--template <templateId>", "Template ID (e.g. viral_auto_plug, ig_fb_price_comment_to_dm)")
		.option("--scope <scope>", "Scope: GLOBAL, CHANNEL, or POST", "CHANNEL")
		.option("--channel <channelId>", "Repeatable channel ID for CHANNEL scope", collectRepeatable, [])
		.option("--post <postId>", "Repeatable post ID for POST scope", collectRepeatable, [])
		.option("--platform <platform>", "Repeatable platform filter", collectRepeatable, [])
		.option("--config <json|@file>", "Custom SimpleAutomationConfig JSON or @path/to/config.json")
		.option("--paused", "Create in paused state instead of active", false)
		.option("--one-off", "Mark as one-off post rule that auto-completes after firing", false)
		.option("--dry-run", "Preview the create request without executing", false)
		.action(
			async (
				opts: {
					name: string;
					description?: string;
					template?: string;
					scope?: string;
					channel: string[];
					post: string[];
					platform: string[];
					config?: string;
					paused?: boolean;
					oneOff?: boolean;
					dryRun?: boolean;
				},
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);
				const auth = resolveAuth(runtime, globals);
				const scope = validateScope(opts.scope);
				const config = opts.config
					? parseJsonObjectInput(opts.config, runtime.cwd, "--config")
					: undefined;

				const body: Record<string, unknown> = {
					name: opts.name,
					...(opts.description ? { description: opts.description } : {}),
					...(opts.template ? { templateId: opts.template } : {}),
					...(scope ? { scope } : {}),
					...(opts.channel.length > 0 ? { channelIds: opts.channel } : {}),
					...(opts.post.length > 0 ? { postIds: opts.post } : {}),
					...(opts.platform.length > 0 ? { platforms: opts.platform } : {}),
					...(config ? { config } : {}),
					isActive: !opts.paused,
					isOneOff: Boolean(opts.oneOff),
				};

				if (opts.dryRun) {
					writeDryRun(runtime, globals, {
						dryRun: true,
						method: "POST",
						path: "/api/v1/automations",
						baseUrl: auth.baseUrl,
						body,
					});
					return;
				}

				const response = await executeRawApiRequest({
					auth,
					method: "POST",
					path: "/api/v1/automations",
					body,
					timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
					...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			},
		);

	cmdGroup
		.command("active <id>")
		.description("Enable or pause a Simple Automation")
		.option("--on", "Enable the automation", false)
		.option("--off", "Pause the automation", false)
		.option("--dry-run", "Preview request without executing", false)
		.action(
			async (
				id: string,
				opts: { on?: boolean; off?: boolean; dryRun?: boolean },
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);
				if (Boolean(opts.on) === Boolean(opts.off)) {
					throw new CliError(
						"Pass exactly one of --on or --off.",
						EXIT_CODES.USAGE,
						"INVALID_TOGGLE",
					);
				}
				const auth = resolveAuth(runtime, globals);
				const path = `/api/v1/automations/${encodeURIComponent(id)}/active`;
				const body = { isActive: Boolean(opts.on) };

				if (opts.dryRun) {
					writeDryRun(runtime, globals, {
						dryRun: true,
						method: "POST",
						path,
						baseUrl: auth.baseUrl,
						body,
					});
					return;
				}

				const response = await executeRawApiRequest({
					auth,
					method: "POST",
					path,
					body,
					timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
					...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			},
		);

	cmdGroup
		.command("dry-run <id>")
		.description("Evaluate nested automation rules against a real post or sample payload")
		.option("--post <postId>", "Evaluate against an existing Post ID")
		.option("--data <json|@file>", "Sample trigger payload JSON or @file")
		.action(
			async (
				id: string,
				opts: { post?: string; data?: string },
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);
				const auth = resolveAuth(runtime, globals);
				const samplePayload = opts.data
					? parseJsonObjectInput(opts.data, runtime.cwd, "--data")
					: undefined;
				const body: Record<string, unknown> = {
					...(opts.post ? { postId: opts.post } : {}),
					...(samplePayload ? { samplePayload } : {}),
				};

				const response = await executeRawApiRequest({
					auth,
					method: "POST",
					path: `/api/v1/automations/${encodeURIComponent(id)}/dry-run`,
					body,
					timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
					...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			},
		);

	cmdGroup
		.command("attach <id>")
		.description("Attach, mute, or override copy for a Simple Automation on one or more posts")
		.option("--post <postId>", "Repeatable Post ID", collectRepeatable, [])
		.option("--mute", "Mute this inherited automation on the given post(s)", false)
		.option("--plug-text <text>", "Per-post override plug comment text")
		.option("--dm-text <text>", "Per-post override DM message text")
		.option("--link-url <url>", "Per-post override CTA URL")
		.option("--dry-run", "Preview request without executing", false)
		.action(
			async (
				id: string,
				opts: {
					post: string[];
					mute?: boolean;
					plugText?: string;
					dmText?: string;
					linkUrl?: string;
					dryRun?: boolean;
				},
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);
				if (opts.post.length === 0) {
					throw new CliError(
						"Provide at least one --post <postId>.",
						EXIT_CODES.USAGE,
						"MISSING_POST_ID",
					);
				}
				const auth = resolveAuth(runtime, globals);
				const overrideSettings: Record<string, string> = {};
				if (opts.plugText) overrideSettings.plugText = opts.plugText;
				if (opts.dmText) overrideSettings.dmText = opts.dmText;
				if (opts.linkUrl) overrideSettings.linkUrl = opts.linkUrl;

				const path = `/api/v1/automations/${encodeURIComponent(id)}/posts`;
				const body: Record<string, unknown> = {
					postIds: opts.post,
					...(opts.mute ? { muted: true } : {}),
					...(Object.keys(overrideSettings).length > 0
						? { overrideSettings }
						: {}),
				};

				if (opts.dryRun) {
					writeDryRun(runtime, globals, {
						dryRun: true,
						method: "POST",
						path,
						baseUrl: auth.baseUrl,
						body,
					});
					return;
				}

				const response = await executeRawApiRequest({
					auth,
					method: "POST",
					path,
					body,
					timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
					...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			},
		);

	cmdGroup
		.command("convert-to-dag <id>")
		.description("Migrate a Simple Automation into the node-based Advanced Workflow Builder")
		.option("--duplicate", "Duplicate into a new paused workflow instead of converting in place", false)
		.option("--dry-run", "Preview request without executing", false)
		.action(
			async (
				id: string,
				opts: { duplicate?: boolean; dryRun?: boolean },
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);
				const auth = resolveAuth(runtime, globals);
				const path = `/api/v1/automations/${encodeURIComponent(id)}/convert-to-dag`;
				const body = { mode: opts.duplicate ? "duplicate" : "in_place" };

				if (opts.dryRun) {
					writeDryRun(runtime, globals, {
						dryRun: true,
						method: "POST",
						path,
						baseUrl: auth.baseUrl,
						body,
					});
					return;
				}

				const response = await executeRawApiRequest({
					auth,
					method: "POST",
					path,
					body,
					timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
					...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			},
		);

	cmdGroup
		.command("delete <id>")
		.description("Permanently delete a Simple Automation")
		.option("--dry-run", "Preview request without executing", false)
		.action(async (id: string, opts: { dryRun?: boolean }, cmd: Command) => {
			const globals = readGlobals(cmd);
			const auth = resolveAuth(runtime, globals);
			const path = `/api/v1/automations/${encodeURIComponent(id)}`;

			if (opts.dryRun) {
				writeDryRun(runtime, globals, {
					dryRun: true,
					method: "DELETE",
					path,
					baseUrl: auth.baseUrl,
				});
				return;
			}

			const response = await executeRawApiRequest({
				auth,
				method: "DELETE",
				path,
				timeoutMs: globals.timeout ?? DEFAULT_TIMEOUT_MS,
				...rawTransport(runtime, globals),
			});
			writeOutput(runtime, globals, response);
		});
}
