import { CliError, DEFAULT_BASE_URL, EXIT_CODES } from "./types";

export const SUPPORTED_MCP_CLIENTS = [
	"claude-desktop",
	"claude-code",
	"cursor",
	"zed",
	"windsurf",
	"openclaw",
] as const;

export type McpClientName = (typeof SUPPORTED_MCP_CLIENTS)[number];
export type McpConfigFormat = "json" | "toml";

export interface McpConfigResult {
	client: McpClientName;
	endpoint: string;
	targetFile: string;
	format: McpConfigFormat;
	config: Record<string, unknown>;
	rendered: string;
	cliCommand?: string;
}

export function isSupportedMcpClient(value: string): value is McpClientName {
	return (SUPPORTED_MCP_CLIENTS as readonly string[]).includes(value);
}

function escapeTomlString(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function renderTomlConfig(endpoint: string, authHeader: string): string {
	return [
		"[mcp_servers.posttu]",
		`url = "${escapeTomlString(endpoint)}"`,
		"",
		"[mcp_servers.posttu.http_headers]",
		`Authorization = "${escapeTomlString(authHeader)}"`,
	].join("\n");
}

/**
 * Builds copy-pasteable Posttu MCP server configuration for popular AI clients
 * targeting `https://posttu.com/api/v1/mcp` (or a custom base URL).
 */
export function buildMcpConfig(options: {
	client: string;
	baseUrl?: string;
	apiKey?: string;
	format?: string;
}): McpConfigResult {
	const normalizedClient = options.client.trim().toLowerCase();
	if (!isSupportedMcpClient(normalizedClient)) {
		throw new CliError(
			`Unsupported MCP client "${options.client}". Supported clients: ${SUPPORTED_MCP_CLIENTS.join(", ")}.`,
			EXIT_CODES.USAGE,
			"UNSUPPORTED_MCP_CLIENT",
		);
	}

	const rawFormat = (options.format ?? "json").trim().toLowerCase();
	if (rawFormat !== "json" && rawFormat !== "toml") {
		throw new CliError(
			`Unsupported format "${options.format}". Expected "json" or "toml".`,
			EXIT_CODES.USAGE,
			"UNSUPPORTED_FORMAT",
		);
	}
	const format: McpConfigFormat = rawFormat;

	const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
	const endpoint = `${baseUrl}/api/v1/mcp`;
	const tokenValue = options.apiKey?.trim() || "YOUR_POSTTU_API_KEY";
	const authHeader = `Bearer ${tokenValue}`;

	let targetFile: string;
	let config: Record<string, unknown>;
	let cliCommand: string | undefined;

	switch (normalizedClient) {
		case "claude-desktop":
			targetFile = "~/Library/Application Support/Claude/claude_desktop_config.json";
			config = {
				mcpServers: {
					posttu: {
						url: endpoint,
						headers: {
							Authorization: authHeader,
						},
					},
				},
			};
			break;
		case "claude-code":
			targetFile = ".mcp.json";
			config = {
				mcpServers: {
					posttu: {
						type: "http",
						url: endpoint,
						headers: {
							Authorization: authHeader,
						},
					},
				},
			};
			cliCommand = `claude mcp add --transport http posttu ${endpoint} --header "Authorization: ${authHeader}"`;
			break;
		case "cursor":
			targetFile = ".cursor/mcp.json";
			config = {
				mcpServers: {
					posttu: {
						url: endpoint,
						headers: {
							Authorization: authHeader,
						},
					},
				},
			};
			break;
		case "zed":
			targetFile = "~/.config/zed/settings.json";
			config = {
				context_servers: {
					posttu: {
						url: endpoint,
						headers: {
							Authorization: authHeader,
						},
					},
				},
			};
			break;
		case "windsurf":
			targetFile = "~/.codeium/windsurf/mcp_config.json";
			config = {
				mcpServers: {
					posttu: {
						serverUrl: endpoint,
						headers: {
							Authorization: authHeader,
						},
					},
				},
			};
			break;
		case "openclaw":
			targetFile = "~/.openclaw/openclaw.json";
			config = {
				mcpServers: {
					posttu: {
						url: endpoint,
						headers: {
							Authorization: authHeader,
						},
					},
				},
			};
			break;
	}

	const rendered =
		format === "toml" ? renderTomlConfig(endpoint, authHeader) : JSON.stringify(config, null, 2);

	return {
		client: normalizedClient,
		endpoint,
		targetFile,
		format,
		config,
		rendered,
		cliCommand,
	};
}
