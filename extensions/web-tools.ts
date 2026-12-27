/**
 * Simple web_search and web_fetch tools backed by Exa's HTTP API.
 *
 * No MCP server is needed: both tools call Exa directly with a resolved API
 * key. The key is resolved when a tool runs, so environment and agent-dir
 * changes are honored without reloading.
 *
 * See `docs/web-tools.md` for setup and behavior.
 */

import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	DEFAULT_FETCH_MAX_CHARACTERS,
	DEFAULT_SEARCH_RESULTS,
	fetchExa,
	formatFetchResult,
	formatSearchResults,
	MAX_FETCH_MAX_CHARACTERS,
	MAX_SEARCH_RESULTS,
	missingKeyMessage,
	resolveExaApiKey,
	searchExa,
} from "../src/web-tools-core.ts";

function requireExaKey(): string {
	const agentDir = getAgentDir();
	const apiKey = resolveExaApiKey({ agentDir });
	if (!apiKey) throw new Error(missingKeyMessage(agentDir));
	return apiKey;
}

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_search",
		label: "Web Search",
		description:
			"Search the web with Exa and return ranked results with titles, URLs, dates, and excerpts. " +
			"Use this for current information, documentation, news, or facts beyond your training data.",
		promptSnippet: "Search the web for current information with source URLs and excerpts",
		promptGuidelines: [
			"Use web_search when the user asks for current information or facts you are not sure about, and cite the returned URLs.",
		],
		parameters: Type.Object({
			query: Type.String({ minLength: 1, description: "Natural-language search query." }),
			numResults: Type.Optional(
				Type.Integer({
					minimum: 1,
					maximum: MAX_SEARCH_RESULTS,
					description: `Number of results to return (default: ${DEFAULT_SEARCH_RESULTS}, max: ${MAX_SEARCH_RESULTS}).`,
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const apiKey = requireExaKey();
			const response = await searchExa(apiKey, params.query, {
				numResults: params.numResults,
				signal,
			});
			return {
				content: [{ type: "text", text: formatSearchResults(response) }],
				details: {
					query: response.query,
					resultCount: response.results.length,
					results: response.results,
				},
			};
		},
	});

	pi.registerTool({
		name: "web_fetch",
		label: "Web Fetch",
		description:
			"Fetch a URL with Exa and return its readable page content (text). " +
			"Use this to read a specific page found by web_search or provided by the user.",
		promptSnippet: "Fetch a web page's readable content from a known URL",
		promptGuidelines: [
			"Use web_fetch to read a specific URL after web_search or when the user provides one; prefer it over guessing page contents.",
		],
		parameters: Type.Object({
			url: Type.String({ minLength: 1, description: "HTTP or HTTPS URL to fetch." }),
			maxCharacters: Type.Optional(
				Type.Integer({
					minimum: 1,
					maximum: MAX_FETCH_MAX_CHARACTERS,
					description: `Maximum content characters to return (default: ${DEFAULT_FETCH_MAX_CHARACTERS}, max: ${MAX_FETCH_MAX_CHARACTERS}).`,
				}),
			),
		}),
		async execute(_toolCallId, params, signal) {
			const apiKey = requireExaKey();
			const result = await fetchExa(apiKey, params.url, {
				maxCharacters: params.maxCharacters,
				signal,
			});
			return {
				content: [{ type: "text", text: formatFetchResult(result) }],
				details: {
					url: result.url,
					title: result.title,
					characters: result.content.length,
					totalCharacters: result.totalCharacters,
					truncated: result.truncated,
				},
			};
		},
	});
}
