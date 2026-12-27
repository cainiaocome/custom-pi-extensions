import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import extension from "../extensions/vercel-token-pass.ts";
import { GATEWAY, GATEWAY_ENV_VAR, PROVIDER_ID } from "../src/vercel-token-pass-core.ts";

interface CapturedProvider {
	id: string;
	baseUrl: string;
	getModels: () => Array<{ id: string }>;
	getAllModels?: () => Array<{ id: string }>;
	stream: unknown;
	streamSimple: unknown;
	refreshModels?: (context: {
		credential?: { type: string; key?: string };
		allowNetwork: boolean;
		signal: AbortSignal;
		publish: (publication: { update: () => void }) => Promise<boolean>;
	}) => Promise<void>;
}

function createPi() {
	const providers: CapturedProvider[] = [];
	return {
		providers,
		pi: {
			registerProvider(provider: CapturedProvider) {
				providers.push(provider);
			},
		},
	};
}

async function withEnv<T>(
	env: Record<string, string | undefined>,
	fn: () => Promise<T>,
): Promise<T> {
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
		const dir = mkdtempSync(join(tmpdir(), "vercel-token-pass-ext-"));
		try {
			await fn(dir);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
}

function mockFetch(handler: (url: string, init?: RequestInit) => Promise<Response> | Response) {
	const original = globalThis.fetch;
	const calls: Array<{ url: string; init?: RequestInit }> = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url = String(input);
		calls.push({ url, init });
		return handler(url, init);
	}) as typeof fetch;
	return {
		calls,
		restore() {
			globalThis.fetch = original;
		},
	};
}

async function withFetch<T>(
	handler: (url: string, init?: RequestInit) => Promise<Response> | Response,
	fn: (calls: Array<{ url: string; init?: RequestInit }>) => Promise<T>,
): Promise<T> {
	const mock = mockFetch(handler);
	try {
		return await fn(mock.calls);
	} finally {
		mock.restore();
	}
}

function captureConsoleError(): { messages: string[]; restore: () => void } {
	const original = console.error;
	const messages: string[] = [];
	console.error = (...args: unknown[]) => {
		messages.push(args.map(String).join(" "));
	};
	return {
		messages,
		restore() {
			console.error = original;
		},
	};
}

test(
	"no key means no provider override and no network call",
	withTempAgent(async (dir) => {
		const consoleError = captureConsoleError();
		try {
			await withEnv({ PI_CODING_AGENT_DIR: dir, [GATEWAY_ENV_VAR]: undefined }, async () => {
				await withFetch(
					() => {
						throw new Error("should not fetch");
					},
					async (calls) => {
						const { pi, providers } = createPi();
						await extension(pi as never);
						assert.equal(providers.length, 0);
						assert.equal(calls.length, 0);
					},
				);
			});
		} finally {
			consoleError.restore();
		}
	}),
);

test(
	"startup fetch failure keeps the built-in catalog and logs an error",
	withTempAgent(async (dir) => {
		const consoleError = captureConsoleError();
		try {
			await withEnv({ PI_CODING_AGENT_DIR: dir, [GATEWAY_ENV_VAR]: "test-key" }, async () => {
				await withFetch(
					() => new Response("denied", { status: 401 }),
					async () => {
						const { pi, providers } = createPi();
						await extension(pi as never);
						assert.equal(providers.length, 0);
						assert.equal(consoleError.messages.length, 1);
						assert.match(consoleError.messages[0]!, /model discovery failed; keeping built-in catalog/);
						assert.match(consoleError.messages[0]!, /HTTP 401/);
					},
				);
			});
		} finally {
			consoleError.restore();
		}
	}),
);

test(
	"successful startup registers an override backed by the token-scoped catalog",
	withTempAgent(async (dir) => {
		await withEnv({ PI_CODING_AGENT_DIR: dir, [GATEWAY_ENV_VAR]: "test-key" }, async () => {
			await withFetch(
				() =>
					new Response(
						JSON.stringify({
							data: [
								{ id: "vendor/a", name: "A", context_window: 64000, max_tokens: 4096 },
								{ id: "vendor/b", tags: ["reasoning"] },
							],
						}),
						{ status: 200 },
					),
				async (calls) => {
					const { pi, providers } = createPi();
					await extension(pi as never);
					assert.equal(calls.length, 1);
					assert.equal(calls[0]?.url, `${GATEWAY}/v1/models`);
					const headers = calls[0]?.init?.headers as Record<string, string>;
					assert.equal(headers.Authorization, "Bearer test-key");
					assert.equal(providers.length, 1);

					const provider = providers[0]!;
					assert.equal(provider.id, PROVIDER_ID);
					assert.equal(provider.baseUrl, `${GATEWAY}/v1`);
					assert.deepEqual(
						provider.getModels().map((model) => model.id),
						["vendor/a", "vendor/b"],
					);
					assert.deepEqual(
						provider.getAllModels?.().map((model) => model.id),
						["vendor/a", "vendor/b"],
					);
					assert.equal(typeof provider.stream, "function");
					assert.equal(typeof provider.streamSimple, "function");
					assert.equal(typeof provider.refreshModels, "function");
				},
			);
		});
	}),
);

test(
	"refreshModels updates the published catalog only when network access is allowed",
	withTempAgent(async (dir) => {
		await withEnv({ PI_CODING_AGENT_DIR: dir, [GATEWAY_ENV_VAR]: "test-key" }, async () => {
			let responseModels = [{ id: "vendor/a" }];
			await withFetch(
				() => new Response(JSON.stringify({ data: responseModels }), { status: 200 }),
				async (calls) => {
					const { pi, providers } = createPi();
					await extension(pi as never);
					const provider = providers[0]!;
					const refresh = provider.refreshModels!;
					const signal = new AbortController().signal;

					// Offline refresh is a no-op.
					await refresh({
						credential: { type: "api_key", key: "refresh-key" },
						allowNetwork: false,
						signal,
						publish: async () => true,
					});
					assert.equal(calls.length, 1);

					// Aborted refresh is a no-op.
					const aborted = new AbortController();
					aborted.abort();
					await refresh({
						credential: { type: "api_key", key: "refresh-key" },
						allowNetwork: true,
						signal: aborted.signal,
						publish: async () => true,
					});
					assert.equal(calls.length, 1);

					// Missing credential is a no-op.
					await refresh({
						allowNetwork: true,
						signal,
						publish: async () => true,
					});
					assert.equal(calls.length, 1);

					// Network refresh uses the credential and publishes an in-place update.
					responseModels = [{ id: "vendor/c" }];
					let update: (() => void) | undefined;
					const published = await refresh({
						credential: { type: "api_key", key: "refresh-key" },
						allowNetwork: true,
						signal,
						publish: async (publication) => {
							update = publication.update;
							return true;
						},
					});
					assert.equal(published, undefined);
					assert.equal(calls.length, 2);
					const headers = calls[1]?.init?.headers as Record<string, string>;
					assert.equal(headers.Authorization, "Bearer refresh-key");
					assert.ok(update);
					assert.deepEqual(
						provider.getModels().map((model) => model.id),
						["vendor/a"],
					);
					update();
					assert.deepEqual(
						provider.getModels().map((model) => model.id),
						["vendor/c"],
					);
				},
			);
		});
	}),
);

test(
	"refreshModels failure keeps the previous catalog and logs",
	withTempAgent(async (dir) => {
		const consoleError = captureConsoleError();
		try {
			await withEnv({ PI_CODING_AGENT_DIR: dir, [GATEWAY_ENV_VAR]: "test-key" }, async () => {
				let fail = false;
				await withFetch(
					() =>
						fail
							? new Response("oops", { status: 500 })
							: new Response(JSON.stringify({ data: [{ id: "vendor/a" }] }), { status: 200 }),
					async () => {
						const { pi, providers } = createPi();
						await extension(pi as never);
						const provider = providers[0]!;
						fail = true;
						let published = false;
						await provider.refreshModels!({
							credential: { type: "api_key", key: "refresh-key" },
							allowNetwork: true,
							signal: new AbortController().signal,
							publish: async () => {
								published = true;
								return true;
							},
						});
						assert.equal(published, false);
						assert.deepEqual(
							provider.getModels().map((model) => model.id),
							["vendor/a"],
						);
						assert.equal(consoleError.messages.length, 1);
						assert.match(consoleError.messages[0]!, /refresh failed/);
					},
				);
			});
		} finally {
			consoleError.restore();
		}
	}),
);

test(
	"auth.json !command credentials are used at startup",
	withTempAgent(async (dir) => {
		writeFileSync(
			join(dir, "auth.json"),
			JSON.stringify({ [PROVIDER_ID]: { type: "api_key", key: "!printf command-key" } }),
		);
		await withEnv({ PI_CODING_AGENT_DIR: dir, [GATEWAY_ENV_VAR]: undefined }, async () => {
			await withFetch(
				() => new Response(JSON.stringify({ data: [{ id: "vendor/a" }] }), { status: 200 }),
				async (calls) => {
					const { pi, providers } = createPi();
					await extension(pi as never);
					assert.equal(providers.length, 1);
					const headers = calls[0]?.init?.headers as Record<string, string>;
					assert.equal(headers.Authorization, "Bearer command-key");
				},
			);
		});
	}),
);
