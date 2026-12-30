import { Posttu, type PosttuReceipt } from "@posttu/sdk";
import packageInfo from "../package.json";

export const CLI_VERSION = packageInfo.version;
export const DEFAULT_BASE_URL = "https://posttu.com";

export const EXIT_CODES = {
	SUCCESS: 0,
	ERROR: 1,
	USAGE: 2,
	AUTH: 3,
	WEBHOOK: 4,
} as const;

export type ExitCode = (typeof EXIT_CODES)[keyof typeof EXIT_CODES];

export type AuthSource = "flag" | "env" | "config" | "default" | "none";

export interface PosttuConfig {
	apiKey?: string;
	baseUrl?: string;
	updatedAt?: string;
}

export interface ResolvedAuth {
	apiKey: string | undefined;
	apiKeySource: AuthSource;
	baseUrl: string;
	baseUrlSource: AuthSource;
	configPath: string;
}

export interface GlobalCliOptions {
	json?: boolean;
	pretty?: boolean;
	apiKey?: string;
	baseUrl?: string;
	timeout?: number;
}

export interface DryRunEnvelope {
	dryRun: true;
	method: string;
	path: string;
	baseUrl: string;
	query?: Record<string, unknown>;
	body?: unknown;
	headers?: Record<string, string>;
}

export interface CliStreams {
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}

export interface CliRuntime {
	env: Record<string, string | undefined>;
	cwd: string;
	homeDir: string;
	configPath?: string;
	fetch?: typeof globalThis.fetch;
	streams: CliStreams;
	isStdoutTty: boolean;
	readStdin?: () => Promise<string>;
}

export class CliError extends Error {
	public readonly exitCode: ExitCode;
	public readonly code: string;
	public readonly details: unknown;
	public readonly receipt?: PosttuReceipt;

	public constructor(
		message: string,
		exitCode: ExitCode = EXIT_CODES.ERROR,
		code = "CLI_ERROR",
		details?: unknown,
		receipt?: PosttuReceipt,
	) {
		super(message);
		this.name = "CliError";
		this.exitCode = exitCode;
		this.code = code;
		this.details = details;
		this.receipt = receipt;
		Object.setPrototypeOf(this, new.target.prototype);
	}
}

export interface ClientFactoryContext {
	client: Posttu;
	auth: ResolvedAuth;
	timeoutMs: number;
}
