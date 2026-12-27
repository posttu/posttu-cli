import { writeReceipt } from "./output";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Posttu } from "@posttu/sdk";
import {
	CliError,
	DEFAULT_BASE_URL,
	EXIT_CODES,
	type AuthSource,
	type ClientFactoryContext,
	type CliRuntime,
	type GlobalCliOptions,
	type PosttuConfig,
	type ResolvedAuth,
} from "./types";

const CONFIG_DIR_MODE = 0o700;
const CONFIG_FILE_MODE = 0o600;
const DEFAULT_TIMEOUT_MS = 30_000;

export function getConfigPath(runtime: Pick<CliRuntime, "configPath" | "env" | "homeDir">): string {
	if (runtime.configPath) {
		return runtime.configPath;
	}
	const xdgConfigHome = runtime.env.XDG_CONFIG_HOME?.trim();
	if (xdgConfigHome) {
		return join(xdgConfigHome, "posttu", "config.json");
	}
	return join(runtime.homeDir, ".config", "posttu", "config.json");
}

export function normalizeBaseUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) {
		throw new CliError("Base URL cannot be empty.", EXIT_CODES.USAGE, "INVALID_BASE_URL");
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new CliError(
			`Invalid base URL "${trimmed}". Expected an http:// or https:// URL.`,
			EXIT_CODES.USAGE,
			"INVALID_BASE_URL",
		);
	}
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new CliError(
			`Unsupported URL protocol "${parsed.protocol}". Expected http: or https:.`,
			EXIT_CODES.USAGE,
			"INVALID_BASE_URL",
		);
	}
	return trimmed.replace(/\/+$/, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function loadConfig(configPath: string): PosttuConfig {
	if (!existsSync(configPath)) {
		return {};
	}
	try {
		const raw = readFileSync(configPath, "utf8");
		const parsed: unknown = JSON.parse(raw);
		if (!isRecord(parsed)) {
			return {};
		}
		const config: PosttuConfig = {};
		if (typeof parsed.apiKey === "string" && parsed.apiKey.trim()) {
			config.apiKey = parsed.apiKey.trim();
		}
		if (typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()) {
			config.baseUrl = parsed.baseUrl.trim().replace(/\/+$/, "");
		}
		if (typeof parsed.updatedAt === "string") {
			config.updatedAt = parsed.updatedAt;
		}
		return config;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		throw new CliError(
			`Failed to read Posttu config at ${configPath}: ${message}`,
			EXIT_CODES.ERROR,
			"CONFIG_READ_ERROR",
		);
	}
}

export function saveConfig(configPath: string, config: PosttuConfig): void {
	const dir = dirname(configPath);
	mkdirSync(dir, { recursive: true, mode: CONFIG_DIR_MODE });
	try {
		chmodSync(dir, CONFIG_DIR_MODE);
	} catch {
		// Ignore chmod failures on filesystems that do not support POSIX modes.
	}

	const payload: PosttuConfig = {
		...(config.apiKey ? { apiKey: config.apiKey.trim() } : {}),
		...(config.baseUrl ? { baseUrl: normalizeBaseUrl(config.baseUrl) } : {}),
		updatedAt: config.updatedAt ?? new Date().toISOString(),
	};

	writeFileSync(configPath, `${JSON.stringify(payload, null, 2)}\n`, {
		encoding: "utf8",
		mode: CONFIG_FILE_MODE,
	});
	try {
		chmodSync(configPath, CONFIG_FILE_MODE);
	} catch {
		// Ignore chmod failures on filesystems that do not support POSIX modes.
	}
}

export function clearConfig(configPath: string): boolean {
	if (!existsSync(configPath)) {
		return false;
	}
	rmSync(configPath, { force: true });
	return true;
}

export function resolveAuth(runtime: CliRuntime, globals: GlobalCliOptions): ResolvedAuth {
	const configPath = getConfigPath(runtime);
	const saved = loadConfig(configPath);

	let apiKey: string | undefined;
	let apiKeySource: AuthSource = "none";

	const flagKey = globals.apiKey?.trim();
	const envKey = runtime.env.POSTTU_API_KEY?.trim();
	const savedKey = saved.apiKey?.trim();

	if (flagKey) {
		apiKey = flagKey;
		apiKeySource = "flag";
	} else if (envKey) {
		apiKey = envKey;
		apiKeySource = "env";
	} else if (savedKey) {
		apiKey = savedKey;
		apiKeySource = "config";
	}

	let baseUrl = DEFAULT_BASE_URL;
	let baseUrlSource: AuthSource = "default";

	const flagBaseUrl = globals.baseUrl?.trim();
	const envBaseUrl = runtime.env.POSTTU_BASE_URL?.trim();
	const savedBaseUrl = saved.baseUrl?.trim();

	if (flagBaseUrl) {
		baseUrl = normalizeBaseUrl(flagBaseUrl);
		baseUrlSource = "flag";
	} else if (envBaseUrl) {
		baseUrl = normalizeBaseUrl(envBaseUrl);
		baseUrlSource = "env";
	} else if (savedBaseUrl) {
		baseUrl = normalizeBaseUrl(savedBaseUrl);
		baseUrlSource = "config";
	}

	return {
		apiKey,
		apiKeySource,
		baseUrl,
		baseUrlSource,
		configPath,
	};
}

export function maskApiKey(apiKey: string | undefined): string | null {
	if (!apiKey) {
		return null;
	}
	const trimmed = apiKey.trim();
	if (trimmed.length <= 8) {
		return `${"•".repeat(Math.max(4, trimmed.length - 2))}${trimmed.slice(-2)}`;
	}
	const prefixLen = Math.min(8, Math.max(4, trimmed.indexOf("_") + 1));
	return `${trimmed.slice(0, prefixLen)}••••${trimmed.slice(-4)}`;
}

export function createClientContext(
	runtime: CliRuntime,
	globals: GlobalCliOptions,
): ClientFactoryContext {
	const auth = resolveAuth(runtime, globals);
	if (!auth.apiKey) {
		throw new CliError(
			"Not authenticated. Run `posttu auth login --key <api-key>` or set the `POSTTU_API_KEY` environment variable.",
			EXIT_CODES.AUTH,
			"MISSING_API_KEY",
		);
	}

	const timeoutMs = globals.timeout ?? DEFAULT_TIMEOUT_MS;
	const client = new Posttu({
		apiKey: auth.apiKey,
		baseUrl: auth.baseUrl,
		timeoutMs,
		fetch: runtime.fetch,
		onReceipt: (receipt): void => writeReceipt(runtime, globals, receipt),
	});

	return { client, auth, timeoutMs };
}
