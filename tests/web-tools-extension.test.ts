import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import extension from "../extensions/web-tools.ts";
import { EXA_API_BASE, EXA_ENV_VAR } from "../src/web-tools-core.ts";

interface ToolResult {
	content: Array<{ type: string; text: string }>;
	details: Record<string, unknown>;
}

interface CapturedTool {
	name: string;
	label: string;
	description: string;
	promptSnippet?: string;
	promptGuidelines?: string[];
	parameters: {
		properties?: Record<string, unknown>;
		required?: string[];
	};
	execute: (
		toolCallId: string,
		params: Record<string, unknown>,
		signal?: AbortSignal,
		onUpdate?: unknown,
		ctx?: unknown,
	) => Promise<ToolResult>;
}

function createPi() {
	const tools = new Map<string, CapturedTool>();
	return {
		tools,
		pi: {
			registerTool(tool: CapturedTool) {
				tools.set(tool.name, tool);
			},
		},
	};
}

async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
	const previous: Record<string, string | undefined> = {};
	for (const key of Object.keys(env)) previous[key] = process.env[key];
	try {
		for (const [key, value] of Object.entries(env)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		return await fn();
	} finally {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function withTempAgent(fn: (dir: string) => Promise<void> | void) {
	return async () => {
		const dir = mkdtempSync(join(tmpdir(), "web-tools-ext-"));
		try {
			await fn(dir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

interface FetchCall {
	url: string;
	init?: RequestInit;
}

async function withFetch<T>(
	handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
	fn: (calls: FetchCall[]) => Promise<T>,
): Promise<T> {
	const original = globalThis.fetch;
	const calls: FetchCall[] = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, init });
		return handler(url, init);
	}) as typeof fetch;
	try {
		return await fn(calls);
	} finally {
		globalThis.fetch = original;
	}
}

test("registers exactly web_search and web_fetch with their schemas", () => {
	const { pi, tools } = createPi();
	extension(pi as never);
	assert.deepEqual([...tools.keys()].sort(), ["web_fetch", "web_search"]);

	const search = tools.get("web_search")!;
	assert.deepEqual(search.parameters.required, ["query"]);
	assert.ok(search.parameters.properties?.query);
	assert.ok(search.parameters.properties?.numResults);
	assert.deepEqual(search.promptGuidelines?.length, 1);

	const fetchTool = tools.get("web_fetch")!;
	assert.deepEqual(fetchTool.parameters.required, ["url"]);
	assert.ok(fetchTool.parameters.properties?.url);
	assert.ok(fetchTool.parameters.properties?.maxCharacters);
});

test(
	"web_search executes against Exa and returns formatted results and details",
	withTempAgent(async (dir) => {
		await withEnv({ PI_CODING_AGENT_DIR: dir, [EXA_ENV_VAR]: "env-key" }, async () => {
			await withFetch(
				() =>
					new Response(
						JSON.stringify({
							results: [
								{
									title: "Pi",
									url: "https://pi.dev",
									highlights: ["coding agent"],
									publishedDate: "2026-01-01T00:00:00Z",
								},
							],
						}),
						{ status: 200 },
					),
				async (calls) => {
					const { pi, tools } = createPi();
					extension(pi as never);
					const result = await tools.get("web_search")!.execute("call-1", {
						query: "pi coding agent",
						numResults: 3,
					});
					assert.equal(calls.length, 1);
					assert.equal(calls[0]?.url, `${EXA_API_BASE}/search`);
					assert.equal((calls[0]?.init?.headers as Record<string, string>)["x-api-key"], "env-key");
					const body = JSON.parse(String(calls[0]?.init?.body));
					assert.equal(body.query, "pi coding agent");
					assert.equal(body.numResults, 3);

					assert.match(result.content[0]!.text, /## Results for "pi coding agent"/);
					assert.match(result.content[0]!.text, /### 1\. Pi/);
					assert.deepEqual(result.details, {
						query: "pi coding agent",
						resultCount: 1,
						results: [
							{
								title: "Pi",
								url: "https://pi.dev",
								snippet: "coding agent",
								publishedDate: "2026-01-01T00:00:00Z",
								author: undefined,
							},
						],
					});
				},
			);
		});
	}),
);

test(
	"web_fetch executes against Exa and returns content and details",
	withTempAgent(async (dir) => {
		await withEnv({ PI_CODING_AGENT_DIR: dir, [EXA_ENV_VAR]: "env-key" }, async () => {
			await withFetch(
				() =>
					new Response(
						JSON.stringify({
							results: [
								{
									url: "https://pi.dev/docs",
									title: "Pi Docs",
									text: "Read the docs.",
								},
							],
						}),
						{ status: 200 },
					),
				async (calls) => {
					const { pi, tools } = createPi();
					extension(pi as never);
					const result = await tools.get("web_fetch")!.execute("call-2", {
						url: "https://pi.dev/docs",
						maxCharacters: 100,
					});
					assert.equal(calls[0]?.url, `${EXA_API_BASE}/contents`);
					assert.equal((calls[0]?.init?.headers as Record<string, string>)["x-api-key"], "env-key");

					assert.match(result.content[0]!.text, /^# Pi Docs\nURL: https:\/\/pi\.dev\/docs/);
					assert.match(result.content[0]!.text, /Read the docs\./);
					assert.deepEqual(result.details, {
						url: "https://pi.dev/docs",
						title: "Pi Docs",
						characters: 14,
						totalCharacters: 14,
						truncated: false,
					});
				},
			);
		});
	}),
);

test(
	"missing key throws an actionable error without making a request",
	withTempAgent(async (dir) => {
		await withEnv({ PI_CODING_AGENT_DIR: dir, [EXA_ENV_VAR]: undefined }, async () => {
			await withFetch(
				() => {
					throw new Error("should not fetch");
				},
				async (calls) => {
					const { pi, tools } = createPi();
					extension(pi as never);
					await assert.rejects(
						() => tools.get("web_search")!.execute("call-1", { query: "test" }),
						(error: Error) => {
							assert.match(error.message, /No Exa API key found/);
							assert.match(error.message, /auth\.json/);
							assert.match(error.message, /web-tools\.json/);
							return true;
						},
					);
					await assert.rejects(
						() => tools.get("web_fetch")!.execute("call-2", { url: "https://example.com" }),
						/No Exa API key found/,
					);
					assert.equal(calls.length, 0);
				},
			);
		});
	}),
);

test(
	"the agent dir is resolved per tool call",
	withTempAgent(async (dir) => {
		const first = join(dir, "first");
		const second = join(dir, "second");
		mkdirSync(first, { recursive: true });
		mkdirSync(second, { recursive: true });
		writeFileSync(join(first, "auth.json"), JSON.stringify({ exa: { type: "api_key", key: "first-key" } }));
		writeFileSync(join(second, "auth.json"), JSON.stringify({ exa: { type: "api_key", key: "second-key" } }));

		await withEnv({ PI_CODING_AGENT_DIR: first, [EXA_ENV_VAR]: undefined }, async () => {
			await withFetch(
				() =>
					new Response(
						JSON.stringify({ results: [{ url: "https://example.com/", title: "Page", text: "ok" }] }),
						{ status: 200 },
					),
				async (calls) => {
					const { pi, tools } = createPi();
					extension(pi as never);
					const fetchTool = tools.get("web_fetch")!;

					await fetchTool.execute("call-1", { url: "https://example.com" });
					assert.equal((calls[0]?.init?.headers as Record<string, string>)["x-api-key"], "first-key");

					process.env.PI_CODING_AGENT_DIR = second;
					await fetchTool.execute("call-2", { url: "https://example.com" });
					assert.equal((calls[1]?.init?.headers as Record<string, string>)["x-api-key"], "second-key");
				},
			);
		});
	}),
);

test(
	"an existing mcp.json exa header works as the key source",
	withTempAgent(async (dir) => {
		writeFileSync(
			join(dir, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					exa: {
						url: "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa",
						headers: { "x-api-key": "mcp-key" },
					},
				},
			}),
		);
		await withEnv({ PI_CODING_AGENT_DIR: dir, [EXA_ENV_VAR]: undefined }, async () => {
			await withFetch(
				() =>
					new Response(
						JSON.stringify({ results: [{ title: "T", url: "https://example.com", text: "x" }] }),
						{ status: 200 },
					),
				async (calls) => {
					const { pi, tools } = createPi();
					extension(pi as never);
					await tools.get("web_search")!.execute("call-1", { query: "q" });
					assert.equal((calls[0]?.init?.headers as Record<string, string>)["x-api-key"], "mcp-key");
				},
			);
		});
	}),
);

test("tool execution propagates API errors", async () => {
	await withTempAgent(async (dir) => {
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ exa: { type: "api_key", key: "secret" } }));
		await withEnv({ PI_CODING_AGENT_DIR: dir, [EXA_ENV_VAR]: undefined }, async () => {
			await withFetch(
				() => new Response("nope secret", { status: 500 }),
				async () => {
					const { pi, tools } = createPi();
					extension(pi as never);
					await assert.rejects(
						() => tools.get("web_search")!.execute("call-1", { query: "q" }),
						(error: Error) => {
							assert.match(error.message, /Exa search error 500/);
							assert.ok(!error.message.includes("secret"));
							return true;
						},
					);
				},
			);
		});
	});
});
