import { createDefaultRuntime, runCli } from "./program";

const exitCode = await runCli(process.argv.slice(2), createDefaultRuntime());
process.exitCode = exitCode;
