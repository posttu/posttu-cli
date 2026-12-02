import { defineConfig } from "tsup";

export default defineConfig([
	{
		entry: {
			cli: "src/cli.ts",
		},
		format: ["esm"],
		dts: false,
		clean: true,
		sourcemap: true,
		target: "node18",
		platform: "node",
		splitting: false,
		treeshake: true,
		banner: {
			js: "#!/usr/bin/env node",
		},
		outExtension() {
			return { js: ".mjs" };
		},
	},
	{
		entry: {
			index: "src/index.ts",
		},
		format: ["esm"],
		dts: true,
		clean: false,
		sourcemap: true,
		target: "node18",
		platform: "node",
		splitting: false,
		treeshake: true,
		outExtension() {
			return { js: ".mjs" };
		},
	},
]);
