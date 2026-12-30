import { isPosttuRead, PosttuApiError, PosttuWebhookVerificationError, type PosttuReceipt } from "@posttu/sdk";
import {
	CliError,
	EXIT_CODES,
	type CliRuntime,
	type DryRunEnvelope,
	type ExitCode,
	type GlobalCliOptions,
} from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatKeyValueLines(record: Record<string, unknown>, indent = ""): string[] {
	const lines: string[] = [];
	for (const [key, value] of Object.entries(record)) {
		if (value === undefined) continue;
		if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			lines.push(`${indent}${key}: ${String(value)}`);
		} else {
			lines.push(`${indent}${key}: ${JSON.stringify(value)}`);
		}
	}
	return lines;
}

export function writeOutput(
	runtime: CliRuntime,
	globals: GlobalCliOptions,
	data: unknown,
	humanText?: string,
): void {
	if (globals.json) {
		const spacing = globals.pretty ? 2 : 0;
		runtime.streams.stdout(`${JSON.stringify(data, null, spacing)}\n`);
		return;
	}

	if (humanText !== undefined && !globals.pretty) {
		runtime.streams.stdout(humanText.endsWith("\n") ? humanText : `${humanText}\n`);
		return;
	}

	if (globals.pretty || typeof data === "object") {
		if (!globals.pretty && isRecord(data)) {
			const keys = Object.keys(data);
			const isFlat = keys.every((k) => {
				const v = data[k];
				return v === null || v === undefined || typeof v !== "object";
			});
			if (isFlat && keys.length > 0 && keys.length <= 10) {
				runtime.streams.stdout(`${formatKeyValueLines(data).join("\n")}\n`);
				return;
			}
		}
		runtime.streams.stdout(`${JSON.stringify(data, null, 2)}\n`);
		return;
	}

	runtime.streams.stdout(`${String(data)}\n`);
}

export function writeDryRun(
	runtime: CliRuntime,
	globals: GlobalCliOptions,
	envelope: DryRunEnvelope,
): void {
	if (globals.json) {
		writeOutput(runtime, globals, envelope);
		return;
	}
	const lines = [
		`[dry-run] ${envelope.method} ${envelope.baseUrl}${envelope.path}`,
		...(envelope.query && Object.keys(envelope.query).length > 0
			? [`Query: ${JSON.stringify(envelope.query, null, 2)}`]
			: []),
		...(envelope.body !== undefined ? [`Body: ${JSON.stringify(envelope.body, null, 2)}`] : []),
	];
	runtime.streams.stdout(`${lines.join("\n")}\n`);
}

const STORAGE_WARNING = "Posttu could not confirm receipt storage. Keep any returned IDs, verify the destination manually and do not resubmit this write.";

function receiptText(receipt: PosttuReceipt): string {
	return [
		receipt.status === "unconfirmed" ? `Warning: ${STORAGE_WARNING}` : "",
		receipt.replayed ? "Posttu returned a saved receipt." : "",
		receipt.requestId ? `Request ID: ${receipt.requestId}` : "",
		receipt.originalRequestId ? `Original request ID: ${receipt.originalRequestId}` : "",
	].filter(Boolean).join("\n");
}

/** Leave stdout as the unchanged provider response, including on a successful replay. */
export function writeReceipt(runtime: CliRuntime, globals: GlobalCliOptions, receipt: PosttuReceipt): void {
	const warning = receipt.status === "unconfirmed" ? STORAGE_WARNING : undefined;
	const message = globals.json
		? JSON.stringify({ receipt, warning }, null, globals.pretty ? 2 : 0)
		: receiptText(receipt);
	runtime.streams.stderr(`${message}\n`);
}

export function handleCliError(
	runtime: CliRuntime,
	globals: GlobalCliOptions,
	error: unknown,
): ExitCode {
	if (error instanceof PosttuApiError) {
		const exitCode: ExitCode =
			error.status === 401 || error.status === 403 ? EXIT_CODES.AUTH : EXIT_CODES.ERROR;

		if (globals.json) {
			const payload = {
				ok: false,
				error: {
					name: error.name,
					message: error.message,
					status: error.status,
					method: error.method,
					endpoint: error.endpoint,
					...(error.receipt ? { receipt: error.receipt } : {}),
					...(error.receipt?.status === "unconfirmed" ? { warning: STORAGE_WARNING } : {}),
					...(error.code ? { code: error.code } : {}),
					...(error.requestId ? { requestId: error.requestId } : {}),
					...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
					...(error.retryable !== undefined ? { retryable: error.retryable } : {}),
					...(error.partial !== undefined ? { partial: error.partial } : {}),
					...(error.outcome ? { outcome: error.outcome } : {}),
					...(error.details !== undefined ? { details: error.details } : {}),
				},
			};
			runtime.streams.stderr(`${JSON.stringify(payload, null, globals.pretty ? 2 : 0)}\n`);
		} else {
			const parts = [
				`Error (${error.status} ${error.method} ${error.endpoint}): ${error.message}`,
			];
			if ([409, 502].includes(error.status) && error.endpoint.startsWith("/api/v1/posts/") && isRecord(error.details)) {
				const ids = Array.isArray(error.details.data) ? error.details.data.filter((item) => typeof item === "string") : [];
				if (ids.length) parts.push(`Check existing targets before sending again. Run posttu posts list --ids ${ids.join(",")}`);
			}
			if (error.endpoint.startsWith("/api/v1/clipper/")) {
				if (isRecord(error.details) && typeof error.details.recovery === "string") parts.push(error.details.recovery);
			} else if (error.partial || error.outcome === "unconfirmed" || error.outcome === "partial_write") {
				parts.push("Check each destination before sending again.");
			}
			if (error.code) parts.push(`Code: ${error.code}`);
			if (error.receipt) parts.push(receiptText(error.receipt));
			if (error.requestId && !error.receipt?.requestId) parts.push(`Request ID: ${error.requestId}`);
			const clipperLimited = error.endpoint.startsWith("/api/v1/clipper/") && error.status === 429;
			if (error.retryAfterMs !== undefined && (clipperLimited || (error.canRetry && isPosttuRead(error.method, error.endpoint)))) {
				parts.push(`Retry after: ${Math.ceil(error.retryAfterMs / 1000)}s`);
			}
			runtime.streams.stderr(`${parts.join("\n")}\n`);
		}
		return exitCode;
	}

	if (error instanceof PosttuWebhookVerificationError) {
		if (globals.json) {
			const payload = {
				ok: false,
				valid: false,
				error: {
					name: error.name,
					code: error.code,
					message: error.message,
				},
			};
			runtime.streams.stderr(`${JSON.stringify(payload, null, globals.pretty ? 2 : 0)}\n`);
		} else {
			runtime.streams.stderr(`Webhook verification failed (${error.code}): ${error.message}\n`);
		}
		return EXIT_CODES.WEBHOOK;
	}

	if (error instanceof CliError) {
		if (globals.json) {
			const payload = {
				ok: false,
				error: {
					name: error.name,
					code: error.code,
					message: error.message,
					...(error.receipt ? { receipt: error.receipt } : {}),
					...(error.receipt?.status === "unconfirmed" ? { warning: STORAGE_WARNING } : {}),
					...(error.details !== undefined ? { details: error.details } : {}),
				},
			};
			runtime.streams.stderr(`${JSON.stringify(payload, null, globals.pretty ? 2 : 0)}\n`);
		} else {
			runtime.streams.stderr(`Error: ${error.message}\n`);
		}
		return error.exitCode;
	}

	const message = error instanceof Error ? error.message : String(error);
	if (globals.json) {
		const payload = {
			ok: false,
			error: {
				name: error instanceof Error ? error.name : "Error",
				message,
			},
		};
		runtime.streams.stderr(`${JSON.stringify(payload, null, globals.pretty ? 2 : 0)}\n`);
	} else {
		runtime.streams.stderr(`Error: ${message}\n`);
	}
	return EXIT_CODES.ERROR;
}
