import type { GetCalendarSchedule } from "@posttu/sdk";
import type { Command } from "commander";
import { createClientContext } from "../config";
import { writeOutput } from "../output";
import { parsePositiveIntegerOption } from "../parsers";
import type { CliRuntime } from "../types";
import { readGlobals } from "./helpers";

interface CalendarListOptions {
	start?: string;
	end?: string;
	channel?: string;
	limit?: string;
	cursor?: string;
}

export function registerCalendarCommands(program: Command, runtime: CliRuntime): void {
	const calendarCmd = program
		.command("calendar")
		.description("Inspect your grouped content calendar schedule");

	calendarCmd
		.command("list")
		.description("List scheduled posts grouped by day")
		.option("--start <iso>", "Start date/time (ISO-8601)")
		.option("--end <iso>", "End date/time (ISO-8601)")
		.option("--channel <id>", "Filter schedule by channel ID")
		.option("--limit <n>", "Maximum number of scheduled items")
		.option("--cursor <cursor>", "Pagination cursor")
		.action(async (opts: CalendarListOptions, cmd: Command) => {
			const globals = readGlobals(cmd);
			const { client } = createClientContext(runtime, globals);

			const body: GetCalendarSchedule = {};
			if (opts.start) body.from = opts.start;
			if (opts.end) body.to = opts.end;
			if (opts.channel) body.channelId = opts.channel;
			if (opts.limit !== undefined) {
				body.limit = parsePositiveIntegerOption(opts.limit, "--limit");
			}
			if (opts.cursor) body.cursor = opts.cursor;

			const response = await client.calendar.list(body);
			writeOutput(runtime, globals, response);
		});
}
