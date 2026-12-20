import { PosttuApiError } from "@posttu/sdk";
import { CliError, EXIT_CODES, type ResolvedAuth } from "./types";

export type AllowedHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

const ALLOWED_METHODS = new Set<AllowedHttpMethod>(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);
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

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
	if (!headerValue) return undefined;
	const trimmed = headerValue.trim();
	if (!trimmed) return undefined;
	if (/^\d+(\.\d+)?$/.test(trimmed)) {
		const seconds = Number.parseFloat(trimmed);
		return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined;
	}
	const targetMs = Date.parse(trimmed);
	return Number.isNaN(targetMs) ? undefined : Math.max(0, targetMs - Date.now());
}

export interface RawApiRequestOptions {
	auth: ResolvedAuth;
	method: AllowedHttpMethod;
	path: string;
	query?: Record<string, string>;
	body?: unknown;
	headers?: Record<string, string>;
	timeoutMs: number;
	fetchImpl?: typeof globalThis.fetch;
}

/**
 * Executes an authenticated raw HTTP request against any Posttu `/api/v1/*` path
 * with automatic 429/5xx retries and structured `PosttuApiError` decoding.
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
			url.searchParams.append(key, value);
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
	const maxRetries = options.method !== "GET" && url.pathname.startsWith("/api/v1/posts/") ? 0 : DEFAULT_MAX_RETRIES;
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
		if (timer) clearTimeout(timer);

		const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));

		if (response.ok) {
			if (response.status === 204) return null;
			const text = await response.text();
			if (!text) return null;
			try {
				return JSON.parse(text) as unknown;
			} catch {
				return text;
			}
		}

		if (RETRYABLE_STATUS_CODES.has(response.status) && attempt < maxRetries) {
			const delayMs =
				response.status === 429 && retryAfterMs !== undefined
					? retryAfterMs
					: 250 * 2 ** attempt;
			await new Promise((resolveDelay) => setTimeout(resolveDelay, delayMs));
			continue;
		}

		const rawText = await response.text().catch(() => "");
		let parsed: unknown;
		if (rawText) {
			try {
				parsed = JSON.parse(rawText) as unknown;
			} catch {
				parsed = undefined;
			}
		}

		let message = `Posttu API error (${response.status} ${response.statusText || "Error"})`;
		let code: string | undefined;
		let details: unknown;
		if (isRecord(parsed)) {
			if (typeof parsed.error === "string" && parsed.error.trim()) {
				message = parsed.error;
			} else if (typeof parsed.message === "string" && parsed.message.trim()) {
				message = parsed.message;
			}
			if (typeof parsed.code === "string") {
				code = parsed.code;
			}
			details = "details" in parsed ? parsed.details : parsed;
		} else if (rawText.trim()) {
			message = rawText.trim();
		}

		throw new PosttuApiError({
			status: response.status,
			endpoint: options.path,
			method: options.method,
			message,
			code,
			details,
			retryAfterMs,
			requestId: response.headers.get("x-request-id") ?? undefined,
		});
	}
}
