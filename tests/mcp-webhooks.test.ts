import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { computeSvixSignature } from "@posttu/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_CODES, runCli, SUPPORTED_MCP_CLIENTS, type CliRuntime } from "../src/index";

async function runSimple(
	tempDir: string,
	argv: string[],
	env: Record<string, string | undefined> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
	let stdout = "";
	let stderr = "";
	const runtime: CliRuntime = {
		env,
		cwd: tempDir,
		homeDir: tempDir,
		configPath: join(tempDir, "config.json"),
		isStdoutTty: false,
		streams: {
			stdout: (text: string): void => {
				stdout += text;
			},
			stderr: (text: string): void => {
				stderr += text;
			},
		},
	};
	const exitCode = await runCli(argv, runtime);
	return { exitCode, stdout, stderr };
}

describe("mcp config & webhooks verify", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "posttu-cli-mcp-wh-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("previews subscriptions and rejects contradictory changes", async () => {
		const res = await runSimple(tempDir, [
			"webhooks", "create", "--url", "https://example.org/hook",
			"--events", "post.publish.success,inbox.comment.created", "--dry-run", "--json",
		]);
		expect(res.exitCode).toBe(0);
		expect(JSON.parse(res.stdout).body.events).toHaveLength(2);
		const conflict = await runSimple(tempDir, [
			"webhooks", "update", "ep_1", "--pause", "--resume", "--dry-run",
		]);
		expect(conflict.exitCode).toBe(EXIT_CODES.USAGE);
	});

	it("generates valid MCP configs for every supported client plus TOML format", async () => {
		for (const client of SUPPORTED_MCP_CLIENTS) {
			const res = await runSimple(tempDir, ["mcp", "config", "--client", client, "--json"]);
			expect(res.exitCode).toBe(EXIT_CODES.SUCCESS);
			const parsed = JSON.parse(res.stdout) as {
				client: string;
				endpoint: string;
				rendered: string;
			};
			expect(parsed.client).toBe(client);
			expect(parsed.endpoint).toBe("https://posttu.com/api/v1/mcp");
			expect(parsed.rendered).toContain("https://posttu.com/api/v1/mcp");
		}

		const tomlRes = await runSimple(
			tempDir,
			[
				"mcp",
				"config",
				"--client",
				"openclaw",
				"--format",
				"toml",
				"--include-key",
				"--json",
			],
			{ POSTTU_API_KEY: "pt_live_mcp_key" },
		);
		expect(tomlRes.exitCode).toBe(EXIT_CODES.SUCCESS);
		const tomlParsed = JSON.parse(tomlRes.stdout) as { rendered: string };
		expect(tomlParsed.rendered).toContain("[mcp_servers.posttu]");
		expect(tomlParsed.rendered).toContain('Authorization = "Bearer pt_live_mcp_key"');

		const invalidClient = await runSimple(tempDir, [
			"mcp",
			"config",
			"--client",
			"unknown-ide",
			"--json",
		]);
		expect(invalidClient.exitCode).toBe(EXIT_CODES.USAGE);
	});

	it("verifies valid Svix webhooks (inline and @file) and fails cleanly on tampering", async () => {
		const secret = `whsec_${Buffer.from("super-secret-signing-key-32bytes").toString("base64")}`;
		const id = "msg_2abc123456";
		const timestamp = String(Math.floor(Date.now() / 1000));
		const payload = JSON.stringify({
			type: "post.published",
			data: { postId: "post_123", platform: "TWITTER" },
		});

		const signature = await computeSvixSignature({
			id,
			timestamp,
			payload,
			secret,
		});

		const inlineRes = await runSimple(tempDir, [
			"webhooks",
			"verify",
			"--secret",
			secret,
			"--id",
			id,
			"--timestamp",
			timestamp,
			"--signature",
			signature,
			"--payload",
			payload,
			"--json",
		]);
		expect(inlineRes.exitCode).toBe(EXIT_CODES.SUCCESS);
		const inlineJson = JSON.parse(inlineRes.stdout) as {
			valid: boolean;
			event: { type: string };
		};
		expect(inlineJson.valid).toBe(true);
		expect(inlineJson.event.type).toBe("post.published");

		const payloadPath = join(tempDir, "webhook.json");
		writeFileSync(payloadPath, payload, "utf8");
		const fileRes = await runSimple(tempDir, [
			"webhooks",
			"verify",
			"--secret",
			secret,
			"--id",
			id,
			"--timestamp",
			timestamp,
			"--signature",
			signature,
			"--payload",
			`@${payloadPath}`,
			"--json",
		]);
		expect(fileRes.exitCode).toBe(EXIT_CODES.SUCCESS);

		const badSigRes = await runSimple(tempDir, [
			"webhooks",
			"verify",
			"--secret",
			secret,
			"--id",
			id,
			"--timestamp",
			timestamp,
			"--signature",
			"v1,invalidSignatureBase64Value==",
			"--payload",
			payload,
			"--json",
		]);
		expect(badSigRes.exitCode).toBe(EXIT_CODES.WEBHOOK);
		const badJson = JSON.parse(badSigRes.stderr) as {
			ok: boolean;
			valid: boolean;
			error: { code: string };
		};
		expect(badJson.ok).toBe(false);
		expect(badJson.valid).toBe(false);
		expect(badJson.error.code).toBe("INVALID_SIGNATURE");
	});
});
