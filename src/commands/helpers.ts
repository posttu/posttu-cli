import type { Command } from "commander";
import type { GlobalCliOptions } from "../types";

export function readGlobals(command: Command): GlobalCliOptions {
	const raw = command.optsWithGlobals<GlobalCliOptions>();
	return {
		json: raw.json === true,
		pretty: raw.pretty === true,
		apiKey: typeof raw.apiKey === "string" ? raw.apiKey : undefined,
		baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : undefined,
		timeout: typeof raw.timeout === "number" ? raw.timeout : undefined,
	};
}
