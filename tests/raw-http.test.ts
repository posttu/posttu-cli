import { expect, it, vi } from "vitest";
import { executeRawApiRequest } from "../src/raw-http";

it("keeps the timeout active while the raw API command reads a response", async (): Promise<void> => {
	vi.useFakeTimers();
	try {
		const fetchImpl = vi.fn<typeof fetch>(async (_, init) => {
			const response = new Response(null, { status: 503 });
			response.text = async () => {
				await vi.advanceTimersByTimeAsync(100);
				if (!init?.signal?.aborted) return '{"error":"timeout ignored"}';
				throw new Error("timeout");
			};
			return response;
		});
		await expect(executeRawApiRequest({
			auth: { apiKey: "test", apiKeySource: "flag", baseUrl: "https://example.test", baseUrlSource: "flag", configPath: "" },
			method: "POST", path: "/api/v1/twitter/posts/delete", timeoutMs: 50, fetchImpl,
		})).rejects.toMatchObject({ status: 503, retryable: false, canRetry: false });
		expect(fetchImpl).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});

it("rejects a malformed platform response and preserves raw non-platform text", async (): Promise<void> => {
	const request = (path: string) => executeRawApiRequest({
		auth: { apiKey: "test", apiKeySource: "flag", baseUrl: "https://example.test", baseUrlSource: "flag", configPath: "" },
		method: "GET", path, timeoutMs: 200, fetchImpl: async () => new Response("<html>bad gateway</html>"),
	});
	await expect(request("/api/v1/instagram/account/me")).rejects.toMatchObject({ code: "PLATFORM_INVALID_RESPONSE" });
	await expect(request("/api/v1/other/text")).resolves.toEqual("<html>bad gateway</html>");
});
