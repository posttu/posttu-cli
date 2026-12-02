import { Posttu } from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext } from "../config";
import { writeOutput } from "../output";
import { camelToKebab, collectRepeatable, kebabToCamel, parseKeyValuePairs } from "../parsers";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface ScrapeCommandOptions {
	param: string[];
}

type ScrapeMethod = (query?: Record<string, string>) => Promise<unknown>;

function isScrapeMethod(value: unknown): value is ScrapeMethod {
	return typeof value === "function";
}

function isNamespaceRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildScraperCatalog(scrapeNamespace: unknown): Record<string, string[]> {
	const catalog: Record<string, string[]> = {};
	if (!isNamespaceRecord(scrapeNamespace)) {
		return catalog;
	}
	for (const [platformKey, entry] of Object.entries(scrapeNamespace)) {
		const slug = camelToKebab(platformKey);
		if (isScrapeMethod(entry)) {
			catalog[slug] = ["(default)"];
		} else if (isNamespaceRecord(entry)) {
			catalog[slug] = Object.keys(entry)
				.filter((actionKey) => isScrapeMethod(entry[actionKey]))
				.map((actionKey) => camelToKebab(actionKey));
		}
	}
	return catalog;
}

function resolveKeyInObject(obj: Record<string, unknown>, rawKey: string): string | undefined {
	if (rawKey in obj) {
		return rawKey;
	}
	const camel = kebabToCamel(rawKey.trim().toLowerCase());
	if (camel in obj) {
		return camel;
	}
	const lower = rawKey.trim().toLowerCase();
	for (const key of Object.keys(obj)) {
		if (key.toLowerCase() === lower || camelToKebab(key) === lower) {
			return key;
		}
	}
	return undefined;
}

export function registerScrapeCommands(program: Command, runtime: CliRuntime): void {
	program
		.command("scrape <platform> [action]")
		.description(
			"Run public social media scrapers across 27+ platforms (use `posttu scrape list` to inspect all actions)",
		)
		.option(
			"--param <key=value>",
			"Repeatable query parameter (e.g. --param handle=posttu)",
			collectRepeatable,
			[],
		)
		.action(
			async (
				platform: string,
				action: string | undefined,
				opts: ScrapeCommandOptions,
				cmd: Command,
			) => {
				const globals = readGlobals(cmd);

				if (platform.trim().toLowerCase() === "list") {
					const placeholder = new Posttu({ apiKey: "list_catalog_placeholder" });
					const catalog = buildScraperCatalog(placeholder.scrape);
					const lines = Object.entries(catalog).map(
						([slug, actions]) => `${slug}: ${actions.join(", ")}`,
					);
					writeOutput(runtime, globals, catalog, lines.join("\n"));
					return;
				}

				const params = parseKeyValuePairs(opts.param, "--param");
				const { client } = createClientContext(runtime, globals);

				const scrapeRoot: unknown = client.scrape;
				if (!isNamespaceRecord(scrapeRoot)) {
					throw new CliError("Scraper namespace is unavailable.", EXIT_CODES.ERROR, "SCRAPE_UNAVAILABLE");
				}

				const platformKey = resolveKeyInObject(scrapeRoot, platform);
				if (!platformKey) {
					const available = Object.keys(scrapeRoot).map(camelToKebab).sort().join(", ");
					throw new CliError(
						`Unknown scraper platform "${platform}". Available platforms: ${available}`,
						EXIT_CODES.USAGE,
						"UNKNOWN_SCRAPER_PLATFORM",
					);
				}

				const platformTarget = scrapeRoot[platformKey];

				if (isScrapeMethod(platformTarget)) {
					const response = await platformTarget(params);
					writeOutput(runtime, globals, response);
					return;
				}

				if (!isNamespaceRecord(platformTarget)) {
					throw new CliError(
						`Scraper platform "${platform}" has no callable actions.`,
						EXIT_CODES.ERROR,
						"INVALID_SCRAPER_NAMESPACE",
					);
				}

				if (!action) {
					const actions = Object.keys(platformTarget).map(camelToKebab).sort().join(", ");
					throw new CliError(
						`Missing scraper action for "${platform}". Available actions: ${actions}`,
						EXIT_CODES.USAGE,
						"MISSING_SCRAPER_ACTION",
					);
				}

				const actionKey = resolveKeyInObject(platformTarget, action);
				if (!actionKey) {
					const actions = Object.keys(platformTarget).map(camelToKebab).sort().join(", ");
					throw new CliError(
						`Unknown scraper action "${action}" for "${platform}". Available actions: ${actions}`,
						EXIT_CODES.USAGE,
						"UNKNOWN_SCRAPER_ACTION",
					);
				}

				const method = platformTarget[actionKey];
				if (!isScrapeMethod(method)) {
					throw new CliError(
						`Scraper action "${platform} ${action}" is not callable.`,
						EXIT_CODES.ERROR,
						"INVALID_SCRAPER_ACTION",
					);
				}

				const response = await method(params);
				writeOutput(runtime, globals, response);
			},
		);
}
