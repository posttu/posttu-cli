import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { Command } from "commander";
import { resolveAuth } from "../config";
import { clipperCommands } from "../generated/clipper";
import { writeDryRun, writeOutput } from "../output";
import { camelToKebab } from "../parsers";
import { executeRawApiRequest, rawTransport } from "../raw-http";
import { CliError, EXIT_CODES, type CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface Field {
	type: "string" | "number" | "integer" | "boolean" | "array" | "object";
	values?: (string | number)[];
	minimum?: number;
	maximum?: number;
	minLength?: number;
	maxLength?: number;
	pattern?: string;
}
interface Variant {
	fields: Record<string, Field>;
	required: string[];
	minProperties?: number;
	excludes?: string[];
}
export interface ClipperCommand {
	command: string;
	summary: string;
	method: "GET" | "POST" | "DELETE";
	path: string;
	effect: "read" | "write" | "paid";
	id?: Field & { name: string };
	variants: Variant[];
}

const limit = 64 * 1024;

// --version is the global CLI version flag, including inside a subcommand.
function fieldFlag(key: string): string {
	return key === "version" ? "rule-version" : camelToKebab(key);
}

function usage(message: string): never {
	throw new CliError(message, EXIT_CODES.USAGE, "INVALID_CLIPPER_REQUEST");
}

function isObject(input: unknown): input is Record<string, unknown> {
	return typeof input === "object" && input !== null && !Array.isArray(input);
}

function parseJson(text: string, flag: string): unknown {
	if (Buffer.byteLength(text) > limit) usage("Clipper accepts at most 64 KB of JSON.");
	try {
		return JSON.parse(text) as unknown;
	} catch {
		usage(`Invalid JSON for ${flag}.`);
	}
}

function fromFile(runtime: CliRuntime, filename: string): string {
	const path = resolve(runtime.cwd, filename);
	try {
		const stat = statSync(path);
		if (!stat.isFile() || stat.size > limit) usage("Choose a JSON file up to 64 KB.");
		return readFileSync(path, "utf8");
	} catch (error: unknown) {
		if (error instanceof CliError) throw error;
		usage("Could not read the Clipper JSON file.");
	}
}

async function fromStdin(runtime: CliRuntime): Promise<string> {
	if (runtime.readStdin) return runtime.readStdin();
	if (process.stdin.isTTY) usage("Pipe JSON into this command or use --file.");
	const chunks: Buffer[] = [];
	let bytes = 0;
	for await (const chunk of process.stdin) {
		const data = Buffer.from(chunk);
		bytes += data.byteLength;
		if (bytes > limit) usage("Clipper accepts at most 64 KB of JSON.");
		chunks.push(data);
	}
	return Buffer.concat(chunks).toString("utf8");
}

function valueFor(runtime: CliRuntime, field: Field, raw: unknown, flag: string): unknown {
	if (typeof raw !== "string") return raw;
	if (field.type === "array" || field.type === "object") {
		return parseJson(raw.startsWith("@") ? fromFile(runtime, raw.slice(1)) : raw, flag);
	}
	if (field.type === "integer" || field.type === "number") {
		if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) usage(`Expected a number for ${flag}.`);
		return Number(raw);
	}
	return raw;
}

function checkField(value: unknown, field: Field, flag: string): void {
	const invalid = (): never => usage(`Check the type or range for ${flag}.`);
	if (field.type === "array") {
		if (!Array.isArray(value)) invalid();
	} else if (field.type === "object") {
		if (!isObject(value)) invalid();
	} else if (field.type === "integer" || field.type === "number") {
		if (typeof value !== "number" || !Number.isFinite(value) ||
			(field.type === "integer" && !Number.isSafeInteger(value)) ||
			(field.minimum !== undefined && value < field.minimum) ||
			(field.maximum !== undefined && value > field.maximum)) invalid();
	} else if (field.type === "boolean") {
		if (typeof value !== "boolean") invalid();
	} else if (typeof value !== "string" ||
		(field.minLength !== undefined && value.length < field.minLength) ||
		(field.maxLength !== undefined && value.length > field.maxLength) ||
		(field.pattern && !new RegExp(field.pattern, "u").test(value))) invalid();
	if (field.values && !field.values.some((choice) => choice === value)) {
		usage(`Choose ${field.values.join(" or ")} for ${flag}.`);
	}
}

function validate(spec: ClipperCommand, input: Record<string, unknown>): void {
	const selected = spec.variants.find((variant) =>
		["action", "mode"].every((key) => {
			const choices = variant.fields[key]?.values;
			return spec.variants.length === 1 || !choices || choices.some((choice) => choice === input[key]);
		}),
	);
	if (!selected) usage("Choose a valid action or mode. Use --help for the available values.");
	for (const key of selected.required) {
		if (!Object.hasOwn(input, key)) usage(`Provide --${fieldFlag(key)} or include ${key} in the request.`);
	}
	for (const [name, value] of Object.entries(input)) {
		const field = selected.fields[name];
		if (!Object.hasOwn(selected.fields, name) || !field) {
			usage("Unexpected field. Check the selected action and keep path IDs out of the JSON body.");
		}
		checkField(value, field, "--" + fieldFlag(name));
	}
	if (selected.excludes?.every((key) => Object.hasOwn(input, key))) {
		usage(`Choose only one of ${selected.excludes.join(", ")}.`);
	}
	if (selected.minProperties && Object.keys(input).length < selected.minProperties) {
		usage("Include at least one project edit.");
	}
	if (Buffer.byteLength(JSON.stringify(input)) > limit) usage("Clipper accepts at most 64 KB of JSON.");
}

async function readInput(
	runtime: CliRuntime,
	spec: ClipperCommand,
	fields: Map<string, Field>,
	opts: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const supplied = [opts.body, opts.file, opts.stdin].filter((item) => item !== undefined);
	if (supplied.length > 1) usage("Use only one of --body, --file or --stdin.");
	const input: Record<string, unknown> = {};
	if (supplied.length) {
		const file = typeof opts.file === "string" ? opts.file : undefined;
		const raw = typeof opts.body === "string" ? opts.body : "";
		const source = file !== undefined ? fromFile(runtime, file)
			: opts.stdin || raw === "-" ? await fromStdin(runtime)
			: raw.startsWith("@") ? fromFile(runtime, raw.slice(1)) : raw;
		const parsed = parseJson(source, "the request body");
		if (!isObject(parsed)) usage("The body must be a JSON object.");
		for (const [name, value] of Object.entries(parsed)) {
			if (!fields.has(name)) usage("The request contains an unknown field. Keep path IDs out of the body.");
			input[name] = value;
		}
	}
	for (const [key, field] of fields) {
		const value = opts[key === "version" ? "ruleVersion" : key];
		if (value === undefined) continue;
		const flag = "--" + fieldFlag(key);
		if (Object.hasOwn(input, key)) usage(`Use ${flag} or a JSON field for ${key}, only once.`);
		input[key] = valueFor(runtime, field, value, flag);
	}
	validate(spec, input);
	return input;
}

function allFields(spec: ClipperCommand): Map<string, Field> {
	const fields = new Map<string, Field>();
	for (const { fields: variant } of spec.variants) {
		for (const [key, field] of Object.entries(variant)) {
			const previous = fields.get(key);
			const values = field.values && previous?.values
				? [...new Set([...previous.values, ...field.values])] : field.values;
			fields.set(key, { ...field, values });
		}
	}
	return fields;
}

export function registerClipperCommands(program: Command, runtime: CliRuntime): void {
	const group = program.command("clipper")
		.description("Find recordings, edit clips, export captions, create private drafts and manage Clipper rules")
		.addHelpText("after", "\nStart with posttu clipper capabilities --json\nGuide: https://docs.posttu.com/guides/clipper");
	for (const spec of clipperCommands) {
		const fields = allFields(spec);
		const command = group.command(spec.command).description(spec.summary);
		if (spec.id) command.argument("<" + spec.id.name + ">");
		if (spec.method !== "GET") {
			command.option("--body <json|@file|->", "JSON request body, @file or - for stdin")
				.option("--file <path>", "Read a JSON request body from a file")
				.option("--stdin", "Read a JSON request body from stdin");
		}
		for (const [name, field] of fields) {
			const type = ["array", "object"].includes(field.type) ? "json|@file" : field.type;
			const flag = "--" + fieldFlag(name) + (field.type === "boolean" ? "" : " <" + type + ">");
			const required = spec.variants.every((variant) => variant.required.includes(name));
			const help = [required && "Required", field.values?.join(" | ")].filter(Boolean).join(" · ");
			command.option(flag, help || name);
		}
		if (spec.effect !== "read") {
			command.option("--idempotency-key <key>", "Required to send. Keep the same key and input on retries.");
		}
		command.option("--dry-run", "Check request fields and print the request without sending it")
			.addHelpText("after", "\nhttps://docs.posttu.com/api-reference/clipper/" + spec.command)
			.action(async (...args: unknown[]): Promise<void> => {
				const globals = readGlobals(command);
				const opts = command.opts<Record<string, unknown>>();
				let path = spec.path;
				if (spec.id) {
					const value = args[0];
					checkField(value, spec.id, spec.id.name);
					path = path.replace("{" + spec.id.name + "}", encodeURIComponent(String(value)));
				}
				const input = await readInput(runtime, spec, fields, opts);
				const query = spec.method === "GET"
					? Object.fromEntries(Object.entries(input).map(([name, value]) => [name, String(value)]))
					: undefined;
				if (query && new URLSearchParams(query).toString().length >= 4096) usage("Shorten the query.");
				const body = spec.method === "GET" ? undefined : input;
				const key = opts.idempotencyKey;
				const headers: Record<string, string> = {};
				if (spec.effect !== "read" && (key !== undefined || !opts.dryRun)) {
					if (typeof key !== "string" || !/^[a-zA-Z0-9._:-]{8,160}$/.test(key)) {
						usage("Set --idempotency-key to 8–160 letters, digits or . _ : - characters.");
					}
					headers["Idempotency-Key"] = key;
				}
				const auth = resolveAuth(runtime, globals);
				const method = spec.method;
				if (opts.dryRun) {
					writeDryRun(runtime, globals, {
						dryRun: true, method, path, baseUrl: auth.baseUrl, body, query,
						...(spec.effect !== "read" && { headers: { "Idempotency-Key": key ? "[provided]" : "[required]" } }),
					});
					return;
				}
				const response = await executeRawApiRequest({
					auth, path, method, body, query, headers,
					timeoutMs: globals.timeout ?? 30_000, ...rawTransport(runtime, globals),
				});
				writeOutput(runtime, globals, response);
			});
	}
}
