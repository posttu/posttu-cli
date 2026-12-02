import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT_CODES, runCli, type CliRuntime } from "../src/index";

interface CapturedRun {
	exitCode: number;
	stdout: string;
	stderr: string;
}

function createTestRuntime(
	tempDir: string,
	overrides: Partial<CliRuntime> = {},
): { runtime: CliRuntime; readOutput: () => { stdout: string; stderr: string } } {
	let stdout = "";
	let stderr = "";
	const runtime: CliRuntime = {
		env: {},
		cwd: tempDir,
		homeDir: tempDir,
		configPath: join(tempDir, ".config", "posttu", "config.json"),
		isStdoutTty: false,
		streams: {
			stdout: (text: string): void => {
				stdout += text;
			},
			stderr: (text: string): void => {
				stderr += text;
			},
		},
		...overrides,
	};
	return {
		runtime,
		readOutput: (): { stdout: string; stderr: string } => ({ stdout, stderr }),
	};
}

async function execCli(
	argv: string[],
	tempDir: string,
	overrides: Partial<CliRuntime> = {},
): Promise<CapturedRun> {
	const { runtime, readOutput } = createTestRuntime(tempDir, overrides);
	const exitCode = await runCli(argv, runtime);
	return { exitCode, ...readOutput() };
}

describe("auth & config persistence", () => {
	let tempDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "posttu-cli-auth-"));
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("saves credentials with 0600 permissions and reports masked status", async () => {
		const login = await execCli(
			[
				"auth",
				"login",
				"--key",
				"pt_live_secret_key_9876",
				"--base-url",
				"https://staging.posttu.com/",
				"--json",
			],
			tempDir,
		);
		expect(login.exitCode).toBe(EXIT_CODES.SUCCESS);
		const loginJson = JSON.parse(login.stdout) as Record<string, unknown>;
		expect(loginJson.authenticated).toBe(true);
		expect(loginJson.baseUrl).toBe("https://staging.posttu.com");
		expect(String(loginJson.apiKey)).toContain("9876");
		expect(String(loginJson.apiKey)).not.toContain("secret_key");

		const configPath = join(tempDir, ".config", "posttu", "config.json");
		const fileMode = statSync(configPath).mode & 0o777;
		expect(fileMode).toBe(0o600);

		const status = await execCli(["auth", "status", "--json"], tempDir);
		expect(status.exitCode).toBe(EXIT_CODES.SUCCESS);
		const statusJson = JSON.parse(status.stdout) as Record<string, unknown>;
		expect(statusJson.authenticated).toBe(true);
		expect(statusJson.apiKeySource).toBe("config");
		expect(statusJson.baseUrlSource).toBe("config");
		expect(statusJson.baseUrl).toBe("https://staging.posttu.com");
	});

	it("prioritizes CLI flags > env vars > config file", async () => {
		await execCli(["auth", "login", "--key", "pt_config_1111"], tempDir);

		const envStatus = await execCli(["auth", "status", "--json"], tempDir, {
			env: {
				POSTTU_API_KEY: "pt_env_2222",
				POSTTU_BASE_URL: "https://env.posttu.com",
			},
		});
		expect(envStatus.exitCode).toBe(EXIT_CODES.SUCCESS);
		const envJson = JSON.parse(envStatus.stdout) as Record<string, unknown>;
		expect(envJson.apiKeySource).toBe("env");
		expect(envJson.baseUrlSource).toBe("env");
		expect(envJson.baseUrl).toBe("https://env.posttu.com");
		expect(String(envJson.apiKey)).toContain("2222");

		const flagStatus = await execCli(
			[
				"--api-key",
				"pt_flag_3333",
				"--base-url",
				"https://flag.posttu.com",
				"auth",
				"status",
				"--json",
			],
			tempDir,
			{
				env: {
					POSTTU_API_KEY: "pt_env_2222",
					POSTTU_BASE_URL: "https://env.posttu.com",
				},
			},
		);
		expect(flagStatus.exitCode).toBe(EXIT_CODES.SUCCESS);
		const flagJson = JSON.parse(flagStatus.stdout) as Record<string, unknown>;
		expect(flagJson.apiKeySource).toBe("flag");
		expect(flagJson.baseUrlSource).toBe("flag");
		expect(String(flagJson.apiKey)).toContain("3333");
	});

	it("verifies API connectivity when --verify is passed and clears config on logout", async () => {
		await execCli(["auth", "login", "--key", "pt_verify_4444"], tempDir);

		let requestedUrl = "";
		let authHeader = "";
		const mockFetch: typeof globalThis.fetch = async (input, init) => {
			requestedUrl = String(input);
			const headers = init?.headers as Record<string, string> | undefined;
			authHeader = headers?.Authorization ?? "";
			return new Response(JSON.stringify({ data: [], hasMore: false }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};

		const verified = await execCli(["auth", "status", "--verify", "--json"], tempDir, {
			fetch: mockFetch,
		});
		expect(verified.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect(requestedUrl).toBe("https://posttu.com/api/v1/posts");
		expect(authHeader).toBe("Bearer pt_verify_4444");
		expect((JSON.parse(verified.stdout) as Record<string, unknown>).verified).toBe(true);

		const logout = await execCli(["auth", "logout", "--json"], tempDir);
		expect(logout.exitCode).toBe(EXIT_CODES.SUCCESS);
		expect((JSON.parse(logout.stdout) as Record<string, unknown>).removed).toBe(true);

		const unauthCall = await execCli(["posts", "list", "--json"], tempDir);
		expect(unauthCall.exitCode).toBe(EXIT_CODES.AUTH);
		const errPayload = JSON.parse(unauthCall.stderr) as {
			ok: boolean;
			error: { code: string };
		};
		expect(errPayload.ok).toBe(false);
		expect(errPayload.error.code).toBe("MISSING_API_KEY");
	});
});
