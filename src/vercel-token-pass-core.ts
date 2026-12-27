/**
 * Pure, testable logic for the vercel-token-pass extension.
 *
 * Resolves a Vercel AI Gateway API key the same way Pi does, translates the
 * gateway's `/v1/models` response into Pi model definitions, and fetches that
 * catalog with an injected fetch implementation so tests stay offline.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Model } from "@earendil-works/pi-ai";

export const PROVIDER_ID = "vercel-ai-gateway";
export const GATEWAY = "https://ai-gateway.vercel.sh";
export const GATEWAY_ENV_VAR = "AI_GATEWAY_API_KEY";

export interface GatewayModel {
	id: string;
	name?: string;
	context_window?: number;
	max_tokens?: number;
	tags?: string[];
	modalities?: { input?: string[] };
	pricing?: {
		input?: string;
		output?: string;
		input_cache_read?: string;
		input_cache_write?: string;
	};
}

export interface ResolveKeyOptions {
	agentDir?: string;
	env?: NodeJS.ProcessEnv;
	/** Injection point for tests; defaults to `execFileSync(..., { shell: true })`. */
	runCommand?: (command: string) => string;
}

export interface FetchModelsOptions {
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

const perMillion = (value?: string | number): number => {
	const n = typeof value === "number" ? value : value === undefined ? NaN : Number.parseFloat(value);
	return Number.isFinite(n) ? n * 1_000_000 : 0;
};

/** The agent dir Pi uses: `$PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
export function defaultAgentDir(env: NodeJS.ProcessEnv = process.env): string {
	return env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

/** Run a `!command` credential helper with Pi's timeout policy. */
export function runCredentialCommand(command: string): string {
	return execFileSync(command, { shell: true, encoding: "utf8", timeout: 10000 }).trim();
}

/**
 * Resolve a key the same way Pi does: stored `auth.json` credential first,
 * then the `AI_GATEWAY_API_KEY` environment variable.
 *
 * `auth.json` keys are either literals or `!command` helpers. A leading `$`
 * is not interpolated here (unlike `models.json` API-key config), so such an
 * entry is ignored and resolution falls back to the environment.
 */
export function resolveKey(options: ResolveKeyOptions = {}): string | undefined {
	const env = options.env ?? process.env;
	const agentDir = options.agentDir ?? defaultAgentDir(env);
	const runCommand = options.runCommand ?? runCredentialCommand;

	try {
		const auth = JSON.parse(readFileSync(join(agentDir, "auth.json"), "utf8")) as Record<
			string,
			{ type?: string; key?: unknown }
		>;
		const entry = auth[PROVIDER_ID];
		if (entry?.type === "api_key" && typeof entry.key === "string" && entry.key.length > 0) {
			const key = entry.key;
			if (key.startsWith("!")) {
				// auth.json supports "!command" keys resolved on demand.
				const out = runCommand(key.slice(1)).trim();
				if (out) return out;
			} else if (!key.startsWith("$")) {
				return key;
			}
		}
	} catch {
		// No auth.json, unreadable, invalid JSON, or a failed helper: fall back to env.
	}
	return env[GATEWAY_ENV_VAR] || undefined;
}

/** Convert one gateway model entry into a Pi model definition. */
export function toModel(m: GatewayModel): Model<"openai-completions"> {
	return {
		id: m.id,
		name: m.name ?? m.id,
		provider: PROVIDER_ID,
		api: "openai-completions",
		baseUrl: `${GATEWAY}/v1`,
		reasoning: m.tags?.includes("reasoning") ?? false,
		input: m.modalities?.input?.includes("image") ? ["text", "image"] : ["text"],
		cost: {
			input: perMillion(m.pricing?.input),
			output: perMillion(m.pricing?.output),
			cacheRead: perMillion(m.pricing?.input_cache_read),
			cacheWrite: perMillion(m.pricing?.input_cache_write),
		},
		contextWindow: m.context_window ?? 128000,
		maxTokens: m.max_tokens ?? 16384,
	} as Model<"openai-completions">;
}

/** Fetch the gateway's token-scoped model catalog. */
export async function fetchModels(
	apiKey: string,
	options: FetchModelsOptions = {},
): Promise<Model<"openai-completions">[]> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const res = await fetchImpl(`${GATEWAY}/v1/models`, {
		headers: { Authorization: `Bearer ${apiKey}` },
		signal: options.signal,
	});
	if (!res.ok) throw new Error(`HTTP ${res.status} from /v1/models`);
	const payload = (await res.json()) as { data?: unknown };
	if (!Array.isArray(payload.data)) {
		throw new Error("Invalid /v1/models response: missing data array");
	}
	return payload.data
		.filter((entry): entry is GatewayModel => {
			return (
				typeof entry === "object" &&
				entry !== null &&
				typeof (entry as { id?: unknown }).id === "string" &&
				(entry as { id: string }).id.trim() !== ""
			);
		})
		.map(toModel);
}
