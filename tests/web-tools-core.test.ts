import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	DEFAULT_FETCH_MAX_CHARACTERS,
	DEFAULT_SEARCH_RESULTS,
	defaultAgentDir,
	EXA_API_BASE,
	EXA_ENV_VAR,
	fetchExa,
	formatFetchResult,
	formatSearchResults,
	missingKeyMessage,
	resolveExaApiKey,
	searchExa,
	validateFetchUrl,
} from "../src/web-tools-core.ts";

function withTempDir(fn: (dir: string) => Promise<void> | void) {
	return async () => {
		const dir = mkdtempSync(join(tmpdir(), "web-tools-core-"));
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

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
	const calls: FetchCall[] = [];
	const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, init });
		return handler(url, init);
	}) as typeof fetch;
	return { calls, fetchImpl };
}

test("defaultAgentDir honors PI_CODING_AGENT_DIR and otherwise uses ~/.pi/agent", () => {
	assert.equal(defaultAgentDir({ PI_CODING_AGENT_DIR: "/custom/agent" }), "/custom/agent");
	assert.match(defaultAgentDir({}), /\.pi[\\/]agent$/);
});

test(
	"resolveExaApiKey prefers EXA_API_KEY over stored sources",
	withTempDir((dir) => {
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ exa: { type: "api_key", key: "auth-key" } }));
		writeFileSync(join(dir, "web-tools.json"), JSON.stringify({ exaApiKey: "config-key" }));
		assert.equal(resolveExaApiKey({ agentDir: dir, env: { [EXA_ENV_VAR]: "env-key" } }), "env-key");
	}),
);

test(
	"resolveExaApiKey reads auth.json exa literal keys and !command helpers",
	withTempDir((dir) => {
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ exa: { type: "api_key", key: "  literal-key  " } }));
		assert.equal(resolveExaApiKey({ agentDir: dir, env: {} }), "literal-key");

		writeFileSync(join(dir, "auth.json"), JSON.stringify({ exa: { type: "api_key", key: "!helper --flag" } }));
		const commands: string[] = [];
		const key = resolveExaApiKey({
			agentDir: dir,
			env: {},
			runCommand: (command) => {
				commands.push(command);
				return " helper-key\n";
			},
		});
		assert.equal(key, "helper-key");
		assert.deepEqual(commands, ["helper --flag"]);
	}),
);

test(
	"resolveExaApiKey skips unusable auth entries and falls back to web-tools.json",
	withTempDir((dir) => {
		writeFileSync(
			join(dir, "auth.json"),
			JSON.stringify({ exa: { type: "oauth", key: "oauth-key" } }),
		);
		writeFileSync(join(dir, "web-tools.json"), JSON.stringify({ exaApiKey: "config-key" }));
		assert.equal(resolveExaApiKey({ agentDir: dir, env: {} }), "config-key");

		writeFileSync(
			join(dir, "auth.json"),
			JSON.stringify({ exa: { type: "api_key", key: "$EXA_KEY_FROM_ENV" } }),
		);
		writeFileSync(join(dir, "web-tools.json"), JSON.stringify({ exaApiKey: "!print helper" }));
		const key = resolveExaApiKey({ agentDir: dir, env: {}, runCommand: () => "from-config-helper" });
		assert.equal(key, "from-config-helper");
	}),
);

test(
	"resolveExaApiKey falls back to the exa MCP header for migration",
	withTempDir((dir) => {
		writeFileSync(
			join(dir, "mcp.json"),
			JSON.stringify({
				mcpServers: {
					exa: {
						url: "https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa",
						headers: { "x-api-key": "${MY_EXA_KEY}" },
					},
				},
			}),
		);
		assert.equal(
			resolveExaApiKey({ agentDir: dir, env: { MY_EXA_KEY: "mcp-env-key" } }),
			"mcp-env-key",
		);

		writeFileSync(
			join(dir, "mcp.json"),
			JSON.stringify({ mcpServers: { exa: { headers: { "x-api-key": "literal-mcp-key" } } } }),
		);
		assert.equal(resolveExaApiKey({ agentDir: dir, env: {} }), "literal-mcp-key");
	}),
);

test(
	"resolveExaApiKey ignores malformed or missing files and returns undefined",
	withTempDir((dir) => {
		writeFileSync(join(dir, "auth.json"), "{not json");
		writeFileSync(join(dir, "web-tools.json"), JSON.stringify({ exaApiKey: "" }));
		writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers: {} }));
		assert.equal(resolveExaApiKey({ agentDir: dir, env: {} }), undefined);
		assert.match(missingKeyMessage(dir), /No Exa API key found/);
		assert.match(missingKeyMessage(dir), /EXA_API_KEY/);
	}),
);

test("searchExa sends the expected request and maps results", async () => {
	const mock = mockFetch(
		() =>
			new Response(
				JSON.stringify({
					results: [
						{
							title: "First result",
							url: "https://example.com/a",
							highlights: ["one", "two"],
							text: "fallback text",
							publishedDate: "2026-01-02T03:04:05Z",
							author: "Alice",
						},
						{
							url: "https://example.com/b",
							text: "Only text",
						},
						{ title: "missing url" },
						"invalid",
					],
				}),
				{ status: 200 },
			),
	);
	const response = await searchExa("secret-key", "  pi extensions  ", { fetchImpl: mock.fetchImpl });
	assert.equal(mock.calls.length, 1);
	assert.equal(mock.calls[0]?.url, `${EXA_API_BASE}/search`);
	assert.equal(mock.calls[0]?.init?.method, "POST");
	const headers = mock.calls[0]?.init?.headers as Record<string, string>;
	assert.equal(headers["x-api-key"], "secret-key");
	assert.equal(headers["Content-Type"], "application/json");
	const body = JSON.parse(String(mock.calls[0]?.init?.body));
	assert.equal(body.query, "pi extensions");
	assert.equal(body.type, "auto");
	assert.equal(body.numResults, DEFAULT_SEARCH_RESULTS);
	assert.deepEqual(body.contents, { highlights: true, text: { maxCharacters: 1000 } });

	assert.equal(response.query, "pi extensions");
	assert.equal(response.results.length, 2);
	assert.deepEqual(response.results[0], {
		title: "First result",
		url: "https://example.com/a",
		snippet: "one … two",
		publishedDate: "2026-01-02T03:04:05Z",
		author: "Alice",
	});
	assert.deepEqual(response.results[1], {
		title: "example.com",
		url: "https://example.com/b",
		snippet: "Only text",
		publishedDate: undefined,
		author: undefined,
	});
});

test("searchExa validates query and numResults", async () => {
	const mock = mockFetch(() => new Response("{}", { status: 200 }));
	await assert.rejects(() => searchExa("key", "   ", { fetchImpl: mock.fetchImpl }), /cannot be empty/);
	await assert.rejects(() => searchExa("key", "query", { numResults: 0, fetchImpl: mock.fetchImpl }), /numResults/);
	await assert.rejects(() => searchExa("key", "query", { numResults: 11, fetchImpl: mock.fetchImpl }), /numResults/);
	assert.equal(mock.calls.length, 0);
});

test("searchExa reports HTTP, malformed, and network errors without leaking the key", async () => {
	const httpError = mockFetch(() => new Response("bad key secret-key", { status: 401 }));
	await assert.rejects(
		() => searchExa("secret-key", "query", { fetchImpl: httpError.fetchImpl }),
		(error: Error) => {
			assert.match(error.message, /Exa search error 401/);
			assert.ok(!error.message.includes("secret-key"));
			assert.match(error.message, /\[REDACTED\]/);
			return true;
		},
	);

	const invalidJson = mockFetch(() => new Response("not json", { status: 200 }));
	await assert.rejects(
		() => searchExa("key", "query", { fetchImpl: invalidJson.fetchImpl }),
		/expected JSON/,
	);

	const invalidShape = mockFetch(() => new Response(JSON.stringify({}), { status: 200 }));
	await assert.rejects(
		() => searchExa("key", "query", { fetchImpl: invalidShape.fetchImpl }),
		/missing results array/,
	);

	const networkError = mockFetch(() => {
		throw new Error("connection refused");
	});
	await assert.rejects(
		() => searchExa("key", "query", { fetchImpl: networkError.fetchImpl }),
		/Exa search failed: connection refused/,
	);
});

test("formatSearchResults renders markdown and empty results", () => {
	const text = formatSearchResults({
		query: "test",
		results: [
			{
				title: "Title",
				url: "https://example.com",
				snippet: "Snippet",
				publishedDate: "2026-01-02T00:00:00Z",
				author: "Alice",
			},
		],
	});
	assert.match(text, /^## Results for "test"/);
	assert.match(text, /### 1\. Title/);
	assert.match(text, /https:\/\/example\.com/);
	assert.match(text, /Published: 2026-01-02 \| Author: Alice/);
	assert.match(text, /Snippet/);
	assert.equal(formatSearchResults({ query: "none", results: [] }), '## Results for "none"\n\n_No results._');
});

test("validateFetchUrl accepts only HTTP(S) URLs", () => {
	assert.equal(validateFetchUrl(" https://example.com/a?b=1 "), "https://example.com/a?b=1");
	assert.throws(() => validateFetchUrl(""), /cannot be empty/);
	assert.throws(() => validateFetchUrl("not a url"), /Invalid URL/);
	assert.throws(() => validateFetchUrl("ftp://example.com/file"), /Only HTTP and HTTPS/);
});

test("fetchExa posts to /contents, truncates content, and reports metadata", async () => {
	const mock = mockFetch(
		() =>
			new Response(
				JSON.stringify({
					statuses: [{ id: "https://example.com/page", status: "success" }],
					results: [
						{
							url: "https://example.com/page",
							title: "Example Page",
							text: "0123456789abcdef",
							publishedDate: "2026-02-03T00:00:00Z",
							author: "Bob",
						},
					],
				}),
				{ status: 200 },
			),
	);
	const result = await fetchExa("secret-key", "https://example.com/page", {
		maxCharacters: 10,
		fetchImpl: mock.fetchImpl,
	});
	assert.equal(mock.calls[0]?.url, `${EXA_API_BASE}/contents`);
	assert.equal(mock.calls[0]?.init?.method, "POST");
	const headers = mock.calls[0]?.init?.headers as Record<string, string>;
	assert.equal(headers["x-api-key"], "secret-key");
	assert.deepEqual(JSON.parse(String(mock.calls[0]?.init?.body)), {
		urls: ["https://example.com/page"],
		text: true,
	});
	assert.deepEqual(result, {
		url: "https://example.com/page",
		title: "Example Page",
		content: "0123456789",
		totalCharacters: 16,
		truncated: true,
		publishedDate: "2026-02-03T00:00:00Z",
		author: "Bob",
	});
});

test("fetchExa defaults maxCharacters and validates its range", async () => {
	const mock = mockFetch(
		() =>
			new Response(
				JSON.stringify({ results: [{ url: "https://example.com/", title: "Home", text: "hello" }] }),
				{ status: 200 },
			),
	);
	const result = await fetchExa("key", "https://example.com", { fetchImpl: mock.fetchImpl });
	assert.equal(result.content, "hello");
	assert.equal(result.truncated, false);
	assert.equal(DEFAULT_FETCH_MAX_CHARACTERS, 20000);
	await assert.rejects(
		() => fetchExa("key", "https://example.com", { maxCharacters: 0, fetchImpl: mock.fetchImpl }),
		/maxCharacters/,
	);
	await assert.rejects(
		() => fetchExa("key", "https://example.com", { maxCharacters: 100001, fetchImpl: mock.fetchImpl }),
		/maxCharacters/,
	);
});

test("fetchExa surfaces Exa status errors, HTTP errors, and missing text", async () => {
	const statusError = mockFetch(
		() =>
			new Response(
				JSON.stringify({
					results: [],
					statuses: [
						{
							status: "error",
							error: { tag: "CRAWL_NOT_FOUND", httpStatusCode: 404 },
						},
					],
				}),
				{ status: 200 },
			),
	);
	await assert.rejects(
		() => fetchExa("key", "https://example.com/missing", { fetchImpl: statusError.fetchImpl }),
		/Exa could not fetch https:\/\/example\.com\/missing: CRAWL_NOT_FOUND \(HTTP 404\)/,
	);

	const httpError = mockFetch(() => new Response("denied secret-key", { status: 403 }));
	await assert.rejects(
		() => fetchExa("secret-key", "https://example.com", { fetchImpl: httpError.fetchImpl }),
		(error: Error) => {
			assert.match(error.message, /Exa contents error 403/);
			assert.ok(!error.message.includes("secret-key"));
			return true;
		},
	);

	const empty = mockFetch(
		() =>
			new Response(
				JSON.stringify({ results: [{ url: "https://example.com/", title: "Empty", text: "   " }] }),
				{ status: 200 },
			),
	);
	await assert.rejects(
		() => fetchExa("key", "https://example.com", { fetchImpl: empty.fetchImpl }),
		/No readable content returned/,
	);

	const invalidShape = mockFetch(() => new Response(JSON.stringify({ ok: true }), { status: 200 }));
	await assert.rejects(
		() => fetchExa("key", "https://example.com", { fetchImpl: invalidShape.fetchImpl }),
		/missing results array/,
	);
});

test("fetchExa falls back to the first result when the returned URL differs slightly", async () => {
	const mock = mockFetch(
		() =>
			new Response(
				JSON.stringify({
					results: [{ url: "https://example.com/final", title: "Redirected", text: "body" }],
				}),
				{ status: 200 },
			),
	);
	const result = await fetchExa("key", "https://example.com/start", { fetchImpl: mock.fetchImpl });
	assert.equal(result.url, "https://example.com/start");
	assert.equal(result.content, "body");
});

test("formatFetchResult includes title, URL, metadata, content, and truncation note", () => {
	const text = formatFetchResult({
		url: "https://example.com/page",
		title: "Example Page",
		content: "short content",
		totalCharacters: 100,
		truncated: true,
		publishedDate: "2026-02-03T00:00:00Z",
		author: "Bob",
	});
	assert.match(text, /^# Example Page\nURL: https:\/\/example\.com\/page/);
	assert.match(text, /Published: 2026-02-03 \| Author: Bob/);
	assert.match(text, /short content/);
	assert.match(text, /Content truncated to 13 characters \(original: 100\)/);
});
