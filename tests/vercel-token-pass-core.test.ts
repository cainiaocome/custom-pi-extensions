import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	defaultAgentDir,
	fetchModels,
	GATEWAY,
	GATEWAY_ENV_VAR,
	type GatewayModel,
	PROVIDER_ID,
	resolveKey,
	runCredentialCommand,
	toModel,
} from "../src/vercel-token-pass-core.ts";

function withTempAgent(fn: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), "vercel-token-pass-core-"));
	try {
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("defaultAgentDir prefers PI_CODING_AGENT_DIR and defaults to ~/.pi/agent", () => {
	assert.equal(defaultAgentDir({ PI_CODING_AGENT_DIR: "/custom/agent" }), "/custom/agent");
	assert.equal(defaultAgentDir({}), join(homedir(), ".pi", "agent"));
});

test("toModel maps gateway metadata, pricing, and defaults", () => {
	const full: GatewayModel = {
		id: "vendor/model",
		name: "Vendor Model",
		context_window: 200000,
		max_tokens: 32768,
		tags: ["reasoning"],
		modalities: { input: ["text", "image"] },
		pricing: {
			input: "0.000001",
			output: "0.0000025",
			input_cache_read: "0.0000005",
			input_cache_write: "0.000003",
		},
	};
	const model = toModel(full);
	assert.equal(model.id, "vendor/model");
	assert.equal(model.name, "Vendor Model");
	assert.equal(model.provider, PROVIDER_ID);
	assert.equal(model.api, "openai-completions");
	assert.equal(model.baseUrl, `${GATEWAY}/v1`);
	assert.equal(model.reasoning, true);
	assert.deepEqual(model.input, ["text", "image"]);
	assert.deepEqual(model.cost, {
		input: 1,
		output: 2.5,
		cacheRead: 0.5,
		cacheWrite: 3,
	});
	assert.equal(model.contextWindow, 200000);
	assert.equal(model.maxTokens, 32768);

	const minimal = toModel({ id: "bare" });
	assert.equal(minimal.name, "bare");
	assert.equal(minimal.reasoning, false);
	assert.deepEqual(minimal.input, ["text"]);
	assert.deepEqual(minimal.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.equal(minimal.contextWindow, 128000);
	assert.equal(minimal.maxTokens, 16384);

	const malformed = toModel({ id: "bad-pricing", pricing: { input: "not-a-number" } });
	assert.equal(malformed.cost.input, 0);
});

test("resolveKey uses AI_GATEWAY_API_KEY when no auth.json exists", () => {
	withTempAgent((agentDir) => {
		assert.equal(resolveKey({ agentDir, env: { [GATEWAY_ENV_VAR]: "env-key" } }), "env-key");
		assert.equal(resolveKey({ agentDir, env: {} }), undefined);
	});
});

test("resolveKey prefers a literal stored auth.json key over the environment", () => {
	withTempAgent((agentDir) => {
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({ [PROVIDER_ID]: { type: "api_key", key: "stored-key" } }),
		);
		assert.equal(
			resolveKey({ agentDir, env: { [GATEWAY_ENV_VAR]: "env-key" } }),
			"stored-key",
		);
	});
});

test("resolveKey runs !command helpers and trims their output", () => {
	withTempAgent((agentDir) => {
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({ [PROVIDER_ID]: { type: "api_key", key: "!secret-tool get vercel" } }),
		);
		let invoked: string | undefined;
		const key = resolveKey({
			agentDir,
			env: { [GATEWAY_ENV_VAR]: "env-key" },
			runCommand: (command) => {
				invoked = command;
				return "  helper-key\n";
			},
		});
		assert.equal(invoked, "secret-tool get vercel");
		assert.equal(key, "helper-key");
	});
});

test("resolveKey falls back to env when a !command helper is empty or fails", () => {
	withTempAgent((agentDir) => {
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({ [PROVIDER_ID]: { type: "api_key", key: "!helper" } }),
		);
		assert.equal(
			resolveKey({
				agentDir,
				env: { [GATEWAY_ENV_VAR]: "env-key" },
				runCommand: () => "\n",
			}),
			"env-key",
		);
		assert.equal(
			resolveKey({
				agentDir,
				env: { [GATEWAY_ENV_VAR]: "env-key" },
				runCommand: () => {
					throw new Error("helper failed");
				},
			}),
			"env-key",
		);
	});
});

test("resolveKey ignores $-prefixed auth.json values and malformed entries", () => {
	withTempAgent((agentDir) => {
		const env = { [GATEWAY_ENV_VAR]: "env-key" };
		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({ [PROVIDER_ID]: { type: "api_key", key: "$SOME_VAR" } }),
		);
		assert.equal(resolveKey({ agentDir, env }), "env-key");

		writeFileSync(
			join(agentDir, "auth.json"),
			JSON.stringify({ [PROVIDER_ID]: { type: "oauth", key: "oauth-key" } }),
		);
		assert.equal(resolveKey({ agentDir, env }), "env-key");

		writeFileSync(join(agentDir, "auth.json"), "{not json");
		assert.equal(resolveKey({ agentDir, env }), "env-key");
	});
});

test("runCredentialCommand executes shell commands and trims output", () => {
	assert.equal(runCredentialCommand("printf '  command-key\\n'"), "command-key");
});

test("fetchModels requests the gateway catalog with bearer auth and maps entries", async () => {
	let url: string | undefined;
	let init: RequestInit | undefined;
	const signal = new AbortController().signal;
	const models = await fetchModels("token-123", {
		signal,
		fetchImpl: (async (input: string | URL | Request, options?: RequestInit) => {
			url = String(input);
			init = options;
			return new Response(
				JSON.stringify({
					data: [
						{ id: "vendor/a", name: "A", context_window: 1000, max_tokens: 100 },
						{ id: "vendor/b" },
					],
				}),
				{ status: 200 },
			);
		}) as typeof fetch,
	});

	assert.equal(url, `${GATEWAY}/v1/models`);
	assert.equal(init?.headers && (init.headers as Record<string, string>).Authorization, "Bearer token-123");
	assert.equal(init?.signal, signal);
	assert.deepEqual(
		models.map((model) => model.id),
		["vendor/a", "vendor/b"],
	);
});

test("fetchModels filters malformed entries", async () => {
	const models = await fetchModels("token", {
		fetchImpl: (async () =>
			new Response(
				JSON.stringify({ data: [null, {}, { id: "" }, { id: "  " }, { id: "valid" }] }),
				{ status: 200 },
			)) as typeof fetch,
	});
	assert.deepEqual(
		models.map((model) => model.id),
		["valid"],
	);
});

test("fetchModels throws for HTTP errors and invalid payloads", async () => {
	await assert.rejects(
		fetchModels("token", {
			fetchImpl: (async () => new Response("nope", { status: 401 })) as typeof fetch,
		}),
		/HTTP 401 from \/v1\/models/,
	);
	await assert.rejects(
		fetchModels("token", {
			fetchImpl: (async () => new Response(JSON.stringify({ models: [] }), { status: 200 })) as typeof fetch,
		}),
		/missing data array/,
	);
});
