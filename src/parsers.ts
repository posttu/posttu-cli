import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CliError, EXIT_CODES } from "./types";

export function parseCsvList(value: string): string[] {
	return value
		.split(",")
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
}

export function collectRepeatable(value: string, previous: string[]): string[] {
	return [...previous, value];
}

export function parseNumberOption(value: string, optionName: string): number {
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) {
		throw new CliError(
			`Invalid number for ${optionName}: "${value}".`,
			EXIT_CODES.USAGE,
			"INVALID_NUMBER",
		);
	}
	return parsed;
}

export function parseIntegerOption(value: string, optionName: string): number {
	const parsed = Number.parseInt(value, 10);
	if (!Number.isFinite(parsed) || String(parsed) !== value.trim()) {
		throw new CliError(
			`Invalid integer for ${optionName}: "${value}".`,
			EXIT_CODES.USAGE,
			"INVALID_INTEGER",
		);
	}
	return parsed;
}

export function parsePositiveIntegerOption(value: string, optionName: string): number {
	const parsed = parseIntegerOption(value, optionName);
	if (parsed <= 0) {
		throw new CliError(
			`Option ${optionName} must be a positive integer, got ${parsed}.`,
			EXIT_CODES.USAGE,
			"INVALID_INTEGER",
		);
	}
	return parsed;
}

export function parseNonNegativeIntegerOption(value: string, optionName: string): number {
	const parsed = parseIntegerOption(value, optionName);
	if (parsed < 0) {
		throw new CliError(
			`Option ${optionName} must be a non-negative integer, got ${parsed}.`,
			EXIT_CODES.USAGE,
			"INVALID_INTEGER",
		);
	}
	return parsed;
}

export function parseRawInput(value: string, cwd: string): string {
	if (!value.startsWith("@")) {
		return value;
	}
	const filePath = resolve(cwd, value.slice(1));
	try {
		return readFileSync(filePath, "utf8");
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		throw new CliError(
			`Unable to read input file "${filePath}": ${message}`,
			EXIT_CODES.USAGE,
			"FILE_READ_ERROR",
		);
	}
}

export function parseJsonInput(value: string, cwd: string, label: string): unknown {
	const raw = parseRawInput(value, cwd);
	try {
		return JSON.parse(raw) as unknown;
	} catch (error: unknown) {
		const message = error instanceof Error ? error.message : String(error);
		throw new CliError(
			`Invalid JSON for ${label}: ${message}`,
			EXIT_CODES.USAGE,
			"INVALID_JSON",
		);
	}
}

export function parseJsonObjectInput(
	value: string,
	cwd: string,
	label: string,
): Record<string, unknown> {
	const parsed = parseJsonInput(value, cwd, label);
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new CliError(
			`Expected a JSON object for ${label}.`,
			EXIT_CODES.USAGE,
			"INVALID_JSON_OBJECT",
		);
	}
	return parsed as Record<string, unknown>;
}

function parseEntries(pairs: readonly string[], optionName: string): [string, string][] {
	const result: [string, string][] = [];
	for (const entry of pairs) {
		const eqIndex = entry.indexOf("=");
		if (eqIndex <= 0) {
			throw new CliError(
				`Invalid ${optionName} value "${entry}". Expected format key=value.`,
				EXIT_CODES.USAGE,
				"INVALID_KEY_VALUE",
			);
		}
		const key = entry.slice(0, eqIndex).trim();
		const val = entry.slice(eqIndex + 1);
		if (!key) {
			throw new CliError(
				`Empty key in ${optionName} value "${entry}". Expected format key=value.`,
				EXIT_CODES.USAGE,
				"INVALID_KEY_VALUE",
			);
		}
		result.push([key, val]);
	}
	return result;
}

export function parseKeyValuePairs(pairs: readonly string[], optionName: string): Record<string, string> {
	return Object.fromEntries(parseEntries(pairs, optionName));
}

/** Preserve repeated keys so the endpoint can validate scalar and array fields. */
export function parseQueryPairs(pairs: readonly string[]): Record<string, string | string[]> {
	const query: Record<string, string | string[]> = Object.create(null);
	for (const [key, value] of parseEntries(pairs, "--query")) {
		const previous = query[key];
		if (Array.isArray(previous)) previous.push(value);
		else query[key] = previous === undefined ? value : [previous, value];
	}
	return query;
}

export function parseHeaderPairs(pairs: readonly string[]): Record<string, string> {
	const headers: Record<string, string> = {};
	for (const entry of pairs) {
		const colonIndex = entry.indexOf(":");
		if (colonIndex <= 0) {
			throw new CliError(
				`Invalid --header value "${entry}". Expected format "Header-Name: value".`,
				EXIT_CODES.USAGE,
				"INVALID_HEADER",
			);
		}
		const name = entry.slice(0, colonIndex).trim();
		const value = entry.slice(colonIndex + 1).trim();
		if (!name) {
			throw new CliError(
				`Empty header name in "${entry}".`,
				EXIT_CODES.USAGE,
				"INVALID_HEADER",
			);
		}
		headers[name] = value;
	}
	return headers;
}

export function normalizeApiPath(rawPath: string): string {
	const trimmed = rawPath.trim();
	if (!trimmed) {
		throw new CliError("API path cannot be empty.", EXIT_CODES.USAGE, "INVALID_PATH");
	}
	if (/^https?:\/\//i.test(trimmed)) {
		throw new CliError(
			`API path must be relative (e.g. "/api/v1/posts"), not a full URL: "${trimmed}". Use --base-url to target another host.`,
			EXIT_CODES.USAGE,
			"INVALID_PATH",
		);
	}
	if (trimmed.startsWith("/")) {
		return trimmed;
	}
	if (trimmed.startsWith("api/")) {
		return `/${trimmed}`;
	}
	return `/api/v1/${trimmed}`;
}

export function camelToKebab(value: string): string {
	return value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function kebabToCamel(value: string): string {
	return value.replace(/[-_/]+([a-zA-Z0-9])/g, (_match, char: string) => char.toUpperCase());
}
