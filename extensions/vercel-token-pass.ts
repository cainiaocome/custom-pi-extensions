/**
 * Vercel Token Pass model filter for Pi.
 *
 * Overrides the built-in `vercel-ai-gateway` provider so its model list comes
 * from `GET /v1/models` (which the gateway scopes to the API key) instead of
 * Pi's static catalog of hundreds of gateway models.
 *
 * Credential resolution matches Pi:
 *   1. stored credential in <agent-dir>/auth.json (from `/login vercel-ai-gateway`)
 *   2. AI_GATEWAY_API_KEY environment variable
 *
 * The agent dir is `$PI_CODING_AGENT_DIR` or `~/.pi/agent`.
 *
 * See `docs/vercel-token-pass.md` for the full guide.
 */
import type { Api, ApiStreamOptions, Credential, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	fetchModels,
	GATEWAY,
	PROVIDER_ID,
	resolveKey,
} from "../src/vercel-token-pass-core.ts";

export default async function (pi: ExtensionAPI) {
	const base = builtinProviders().find((p) => p.id === PROVIDER_ID);
	if (!base) return;

	let models: readonly Model<"openai-completions">[];
	try {
		const apiKey = resolveKey();
		if (!apiKey) return; // Let Pi's normal auth/status handle an unconfigured provider.
		models = await fetchModels(apiKey, { signal: AbortSignal.timeout(15000) });
	} catch (err) {
		console.error(`vercel-token-pass: model discovery failed; keeping built-in catalog (${String(err)}).`);
		return;
	}

	const api = openAICompletionsApi();
	pi.registerProvider({
		// Reuse the built-in provider's auth and classifier behavior, but route
		// chat requests through the gateway's OpenAI-compatible endpoint.
		...base,
		baseUrl: `${GATEWAY}/v1`,
		getModels: () => models,
		getAllModels: () => models,
		stream: (model: Model<Api>, context: TranscriptContext, options?: ApiStreamOptions<Api>) =>
			api.stream(model as never, context, options),
		streamSimple: (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) =>
			api.streamSimple(model as never, context, options),
		refreshModels: async ({
			credential,
			allowNetwork,
			signal,
			publish,
		}: {
			credential?: Credential;
			allowNetwork: boolean;
			signal: AbortSignal;
			publish: (p: { update: () => void }) => Promise<boolean>;
		}) => {
			if (!allowNetwork || signal.aborted) return;
			const apiKey = credential?.type === "api_key" ? credential.key : undefined;
			if (!apiKey) return;
			try {
				const fetched = await fetchModels(apiKey, { signal });
				if (signal.aborted) return;
				await publish({
					update: () => {
						models = fetched;
					},
				});
			} catch (err) {
				if (!signal.aborted) console.error(`vercel-token-pass: refresh failed (${String(err)}).`);
			}
		},
	} as never);
}
