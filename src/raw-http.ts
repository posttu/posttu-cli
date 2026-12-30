import { writeReceipt } from "./output";
import { isPosttuRead, PosttuApiError, readPosttuSuccess, type PosttuReceipt } from "@posttu/sdk";
import { CliError, EXIT_CODES, type ResolvedAuth, type CliRuntime, type GlobalCliOptions } from "./types";

export type AllowedHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const ALLOWED_METHODS = new Set<AllowedHttpMethod>(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const DEFAULT_MAX_RETRIES = 2;

export function parseHttpMethod(rawMethod: string): AllowedHttpMethod {
	const upper = rawMethod.trim().toUpperCase();
	if (ALLOWED_METHODS.has(upper as AllowedHttpMethod)) {
		return upper as AllowedHttpMethod;
	}
	throw new CliError(
		`Unsupported HTTP method "${rawMethod}". Expected one of: GET, POST, PUT, PATCH, DELETE.`,
		EXIT_CODES.USAGE,
		"INVALID_HTTP_METHOD",
	);
}

export interface RawApiRequestOptions {
	auth: ResolvedAuth;
	method: AllowedHttpMethod;
	path: string;
	query?: Record<string, string | string[]>;
	body?: unknown;
	headers?: Record<string, string>;
	timeoutMs: number;
	fetchImpl?: typeof globalThis.fetch;
	onReceipt?: (receipt: PosttuReceipt) => void;
}

export function rawTransport(runtime: CliRuntime, globals: GlobalCliOptions): Pick<RawApiRequestOptions, "fetchImpl" | "onReceipt"> {
	return {
		fetchImpl: runtime.fetch,
		onReceipt: (receipt): void => writeReceipt(runtime, globals, receipt),
	};
}

/**
 * Executes an authenticated raw HTTP request against any Posttu `/api/v1/*` path
 * with automatic read retries and structured `PosttuApiError` decoding.
 */
export async function executeRawApiRequest(options: RawApiRequestOptions): Promise<unknown> {
	if (!options.auth.apiKey) {
		throw new CliError(
			"Not authenticated. Run `posttu auth login --key <api-key>` or set `POSTTU_API_KEY`.",
			EXIT_CODES.AUTH,
			"MISSING_API_KEY",
		);
	}

	const fetchFn = options.fetchImpl ?? globalThis.fetch;
	const url = new URL(`${options.auth.baseUrl}${options.path}`);
	if (options.query) {
		for (const [key, value] of Object.entries(options.query)) {
			if (Array.isArray(value)) {
				for (const item of value) url.searchParams.append(key, item);
			} else {
				url.searchParams.append(key, value);
			}
		}
	}

	const headers: Record<string, string> = {
		Accept: "application/json",
		...(options.headers ?? {}),
		Authorization: `Bearer ${options.auth.apiKey}`,
	};

	const hasBody = options.method !== "GET" && options.body !== undefined;
	if (hasBody && !Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
		headers["Content-Type"] = "application/json";
	}
	const maxRetries = isPosttuRead(options.method, url.pathname) ? DEFAULT_MAX_RETRIES : 0;
	const serializedBody = hasBody ? JSON.stringify(options.body) : undefined;

	for (let attempt = 0; ; attempt++) {
		const controller = new AbortController();
		const timer =
			options.timeoutMs > 0
				? setTimeout(() => {
						controller.abort(new Error(`Posttu request timed out after ${options.timeoutMs}ms`));
					}, options.timeoutMs)
				: undefined;

		let response: Response;
		try {
			response = await fetchFn(url.toString(), {
				method: options.method,
				headers,
				body: serializedBody,
				signal: controller.signal,
			});
		} catch (error: unknown) {
			if (timer) clearTimeout(timer);
			if (attempt < maxRetries) {
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 250 * 2 ** attempt));
				continue;
			}
			throw error;
		}
		let error: PosttuApiError;
		try {
			if (response.ok) {
				return (await readPosttuSuccess(response, options.method, url.pathname, options.onReceipt, serializedBody)) ?? null;
			}
			error = await PosttuApiError.fromResponse(response, options.method, options.path);
		} finally {
			if (timer) clearTimeout(timer);
		}
		if (!error.canRetry || attempt >= maxRetries) throw error;
		const delayMs = Math.max(error.retryAfterMs ?? 0, 250 * 2 ** attempt);
		await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
	}
}
