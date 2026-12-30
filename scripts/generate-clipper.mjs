#!/usr/bin/env node
// node scripts/generate-clipper.mjs path/to/openapi.json
import { readFileSync, writeFileSync } from "node:fs";
const source = process.argv[2];
if (!source) throw new Error("Supply the Posttu OpenAPI 3.1 JSON file.");
const { paths } = JSON.parse(readFileSync(source, "utf8"));
const commands = new Map();

function field(schema) {
	const { type, enum: values, minimum, maximum, minLength, maxLength, pattern } = schema;
	const kind = type ?? (schema.oneOf?.every((option) => option.type === "object") ? "object" : null);
	if (!kind) throw new Error("Unsupported Clipper flag");
	return { type: kind, values: "const" in schema ? [schema.const] : values, minimum, maximum, minLength, maxLength, pattern };
}

for (const [path, item] of Object.entries(paths)) {
	if (!path.startsWith("/api/v1/clipper/")) continue;
	for (const [method, operation] of Object.entries(item)) {
		if (!["get", "post", "delete"].includes(method)) throw new Error("Unsupported method on " + path);
		const { operationId, parameters, summary, requestBody } = operation;
		const command = operationId.replace(/^clipper/, "").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
		if (commands.has(command)) throw new Error("Duplicate Clipper command " + command);
		const ids = parameters.filter((param) => param.in === "path");
		if (ids.length > 1) throw new Error("Unexpected number of path arguments for " + command);
		const id = ids[0];
		const query = parameters.filter((param) => param.in === "query");
		const key = parameters.find((param) => param.in === "header" && param.name === "Idempotency-Key");
		const effect = operation["x-posttu-effect"];
		if ((effect !== "read") !== Boolean(key?.required)) throw new Error("Check request key for " + command);
		const schema = requestBody?.content["application/json"].schema ?? {
			properties: Object.fromEntries(query.map((param) => [param.name, param.schema])),
			required: query.filter((param) => param.required).map((param) => param.name),
		};
		const variants = (schema.oneOf ?? [schema]).map(({ properties, required, minProperties, not }) => ({
			fields: Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, field(value)])),
			required: required ?? [],
			minProperties, excludes: not?.required,
		}));
		commands.set(command, {
			command, summary, method: method.toUpperCase(), path, effect,
			id: id && { name: id.name, ...field(id.schema) }, variants,
		});
	}
}
if (!commands.size) throw new Error("No Clipper operations in this spec.");
const lines = [
	"// Generated from Posttu OpenAPI 3.1 by scripts/generate-clipper.mjs.",
	'import type { ClipperCommand } from "../commands/clipper";',
	"",
	"export const clipperCommands: readonly ClipperCommand[] = [",
	...Array.from(commands.values(), (op) => "  " + JSON.stringify(op) + ","),
	"];",
	"",
];
writeFileSync(new URL("../src/generated/clipper.ts", import.meta.url), lines.join("\n"));
console.log(`Generated ${commands.size} commands.`);
