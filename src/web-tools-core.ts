/**
 * Pure, testable logic for the web-tools extension.
 *
 * Uses Exa's HTTP API for both search (`POST /search`) and page content
 * (`POST /contents`) so the two tools need no MCP server and no runtime
 * dependencies beyond Node's built-in fetch.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const EXA_API_BASE = "https://api.exa.ai";
export const EXA_ENV_VAR = "EXA_API_KEY";
export const WEB_TOOLS_CONFIG_FILENAME = "web-tools.json";
export const DEFAULT_SEARCH_RESULTS = 5;
export const MAX_SEARCH_RESULTS = 10;
export const DEFAULT_FETCH_MAX_CHARACTERS = 20_000;
export const MAX_FETCH_MAX_CHARACTERS = 100_000;
const SEARCH_TIMEOUT_MS = 30_000;
const FETCH_TIMEOUT_MS = 60_000;

export interface ResolveExaKeyOptions {
	agentDir?: string;
	env?: NodeJS.ProcessEnv;
	/** Injection point for tests; defaults to `execFileSync(..., { shell: true })`. */
	runCommand?: (command: string) => string;
}

export interface SearchExaOptions {
	numResults?: number;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

export interface ExaSearchResult {
	title: string;
	url: string;
	snippet: string;
	publishedDate?: string;
	author?: string;
}

export interface ExaSearchResponse {
	query: string;
	results: ExaSearchResult[];
}

export interface FetchExaOptions {
	maxCharacters?: number;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

export interface ExaFetchResult {
	url: string;
	title: string;
	content: string;
	totalCharacters: number;
	truncated: boolean;
	publishedDate?: string;
	author?: string;
}

/** The agent dir Pi uses: `$PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
export function defaultAgentDir(env: NodeJS.ProcessEnv = process.env): string {
	return env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

/** Run a `!command` credential helper with Pi's timeout policy. */
export function runCredentialCommand(command: string): string {
	return execFileSync(command, { shell: true, encoding: "utf8", timeout: 10000 }).trim();
}

function readJsonFile(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return undefined;
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Resolve a credential string: literal value, `!command` helper, or (when
 * enabled) a single `${ENV_VAR}` reference as used in Pi's mcp.json headers.
 */
function resolveSecretValue(
	value: unknown,
	env: NodeJS.ProcessEnv,
	runCommand: (command: string) => string,
	allowEnvReference: boolean,
): string | undefined {
	if (typeof value !== "string") return undefined;
	const raw = value.trim();
	if (!raw) return undefined;

	if (raw.startsWith("!")) {
		try {
			const output = runCommand(raw.slice(1)).trim();
			return output || undefined;
		} catch {
			return undefined;
		}
	}

	if (raw.startsWith("$")) {
		if (!allowEnvReference) return undefined;
		const match = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(raw);
		if (!match) return undefined;
		return env[match[1]!]?.trim() || undefined;
	}

	return raw;
}

/**
 * Resolve an Exa API key without logging or modifying any config.
 *
 * Sources, in order:
 *   1. `EXA_API_KEY`
 *   2. `<agentDir>/auth.json` -> `exa` API-key credential (literal or `!command`)
 *   3. `<agentDir>/web-tools.json` -> `exaApiKey`
 *   4. `<agentDir>/mcp.json` -> `mcpServers.exa.headers["x-api-key"]`
 *      (migration fallback for an existing Exa MCP server entry)
 *
 * Missing, malformed, or unreadable files are skipped silently.
 */
export function resolveExaApiKey(options: ResolveExaKeyOptions = {}): string | undefined {
	const env = options.env ?? process.env;
	const agentDir = options.agentDir ?? defaultAgentDir(env);
	const runCommand = options.runCommand ?? runCredentialCommand;

	const fromEnv = env[EXA_ENV_VAR]?.trim();
	if (fromEnv) return fromEnv;

	const auth = readJsonFile(join(agentDir, "auth.json"));
	if (isRecord(auth) && isRecord(auth.exa)) {
		const entry = auth.exa;
		if (entry.type === "api_key") {
			const key = resolveSecretValue(entry.key, env, runCommand, false);
			if (key) return key;
		}
	}

	const config = readJsonFile(join(agentDir, WEB_TOOLS_CONFIG_FILENAME));
	if (isRecord(config)) {
		const key = resolveSecretValue(config.exaApiKey, env, runCommand, false);
		if (key) return key;
	}

	const mcp = readJsonFile(join(agentDir, "mcp.json"));
	const exaServer =
		isRecord(mcp) && isRecord(mcp.mcpServers) && isRecord(mcp.mcpServers.exa) ? mcp.mcpServers.exa : undefined;
	if (exaServer && isRecord(exaServer.headers)) {
		const key = resolveSecretValue(exaServer.headers["x-api-key"], env, runCommand, true);
		if (key) return key;
	}

	return undefined;
}

function redact(text: string, secret: string): string {
	return secret ? text.replaceAll(secret, "[REDACTED]") : text;
}

function exaHeaders(apiKey: string): Record<string, string> {
	return {
		"x-api-key": apiKey,
		"Content-Type": "application/json",
	};
}

function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
	const timeout = AbortSignal.timeout(timeoutMs);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function errorDetail(err: unknown): string {
	if (!(err instanceof Error)) return String(err);
	if (err.name === "TimeoutError") return "request timed out";
	return err.message;
}

function normalizeHighlights(value: unknown): string {
	if (!Array.isArray(value)) return "";
	return value
		.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
		.map((item) => item.trim())
		.join(" … ");
}

function hostnameLabel(url: string, index: number): string {
	try {
		return new URL(url).hostname || `Source ${index + 1}`;
	} catch {
		return `Source ${index + 1}`;
	}
}

function nonEmptyString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Search the web with Exa and return normalized results. */
export async function searchExa(
	apiKey: string,
	query: string,
	options: SearchExaOptions = {},
): Promise<ExaSearchResponse> {
	const trimmedQuery = query.trim();
	if (!trimmedQuery) throw new Error("Search query cannot be empty.");

	const numResults = options.numResults ?? DEFAULT_SEARCH_RESULTS;
	if (!Number.isInteger(numResults) || numResults < 1 || numResults > MAX_SEARCH_RESULTS) {
		throw new Error(`numResults must be an integer from 1 to ${MAX_SEARCH_RESULTS}.`);
	}

	const fetchImpl = options.fetchImpl ?? fetch;
	const signal = requestSignal(options.signal, SEARCH_TIMEOUT_MS);

	let response: Response;
	try {
		response = await fetchImpl(`${EXA_API_BASE}/search`, {
			method: "POST",
			headers: exaHeaders(apiKey),
			body: JSON.stringify({
				query: trimmedQuery,
				type: "auto",
				numResults,
				contents: {
					highlights: true,
					text: { maxCharacters: 1000 },
				},
			}),
			signal,
		});
	} catch (err) {
		throw new Error(`Exa search failed: ${redact(errorDetail(err), apiKey)}`);
	}

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		const detail = redact(body.trim(), apiKey).slice(0, 300);
		throw new Error(`Exa search error ${response.status}${detail ? `: ${detail}` : ""}`);
	}

	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new Error("Invalid Exa search response: expected JSON.");
	}
	if (!isRecord(payload) || !Array.isArray(payload.results)) {
		throw new Error("Invalid Exa search response: missing results array.");
	}

	const results: ExaSearchResult[] = [];
	for (const [index, entry] of payload.results.entries()) {
		if (!isRecord(entry)) continue;
		const url = nonEmptyString(entry.url);
		if (!url) continue;
		const text = nonEmptyString(entry.text) ?? "";
		const snippet = normalizeHighlights(entry.highlights) || text.slice(0, 1000);
		results.push({
			title: nonEmptyString(entry.title) ?? hostnameLabel(url, index),
			url,
			snippet,
			publishedDate: nonEmptyString(entry.publishedDate),
			author: nonEmptyString(entry.author),
		});
	}

	return { query: trimmedQuery, results };
}

/** Format normalized search results as markdown for the model. */
export function formatSearchResults(response: ExaSearchResponse): string {
	const header = `## Results for "${response.query}"`;
	if (response.results.length === 0) return `${header}\n\n_No results._`;

	const items = response.results.map((result, index) => {
		const lines = [`### ${index + 1}. ${result.title}`, result.url];
		const meta: string[] = [];
		if (result.publishedDate) meta.push(`Published: ${result.publishedDate.slice(0, 10)}`);
		if (result.author) meta.push(`Author: ${result.author}`);
		if (meta.length > 0) lines.push(meta.join(" | "));
		if (result.snippet) lines.push("", result.snippet);
		return lines.join("\n");
	});
	return `${header}\n\n${items.join("\n\n")}`;
}

/** Validate and normalize a fetch URL before sending it to Exa. */
export function validateFetchUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) throw new Error("URL cannot be empty.");
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error(`Invalid URL: ${trimmed}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Only HTTP and HTTPS URLs can be fetched.");
	}
	return url.toString();
}

/** Fetch clean page content with Exa's `/contents` endpoint. */
export async function fetchExa(
	apiKey: string,
	rawUrl: string,
	options: FetchExaOptions = {},
): Promise<ExaFetchResult> {
	const url = validateFetchUrl(rawUrl);
	const maxCharacters = options.maxCharacters ?? DEFAULT_FETCH_MAX_CHARACTERS;
	if (!Number.isInteger(maxCharacters) || maxCharacters < 1 || maxCharacters > MAX_FETCH_MAX_CHARACTERS) {
		throw new Error(`maxCharacters must be an integer from 1 to ${MAX_FETCH_MAX_CHARACTERS}.`);
	}

	const fetchImpl = options.fetchImpl ?? fetch;
	const signal = requestSignal(options.signal, FETCH_TIMEOUT_MS);

	let response: Response;
	try {
		response = await fetchImpl(`${EXA_API_BASE}/contents`, {
			method: "POST",
			headers: exaHeaders(apiKey),
			body: JSON.stringify({ urls: [url], text: true }),
			signal,
		});
	} catch (err) {
		throw new Error(`Exa fetch failed: ${redact(errorDetail(err), apiKey)}`);
	}

	if (!response.ok) {
		const body = await response.text().catch(() => "");
		const detail = redact(body.trim(), apiKey).slice(0, 300);
		throw new Error(`Exa contents error ${response.status}${detail ? `: ${detail}` : ""}`);
	}

	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new Error("Invalid Exa contents response: expected JSON.");
	}
	if (!isRecord(payload) || !Array.isArray(payload.results)) {
		throw new Error("Invalid Exa contents response: missing results array.");
	}

	if (Array.isArray(payload.statuses)) {
		const failed = payload.statuses.find((status) => isRecord(status) && status.status === "error");
		if (isRecord(failed)) {
			const detail = isRecord(failed.error) ? failed.error : {};
			const tag = nonEmptyString(detail.tag) ?? "unknown error";
			const httpStatus = typeof detail.httpStatusCode === "number" ? ` (HTTP ${detail.httpStatusCode})` : "";
			throw new Error(`Exa could not fetch ${url}: ${tag}${httpStatus}`);
		}
	}

	const page = payload.results.find((entry) => isRecord(entry) && nonEmptyString(entry.url) === url) ?? payload.results[0];
	if (!isRecord(page)) {
		throw new Error(`No content returned for ${url}.`);
	}
	const fullText = nonEmptyString(page.text);
	if (!fullText) {
		throw new Error(`No readable content returned for ${url}.`);
	}

	const content = fullText.slice(0, maxCharacters);
	return {
		url,
		title: nonEmptyString(page.title) ?? url,
		content,
		totalCharacters: fullText.length,
		truncated: fullText.length > content.length,
		publishedDate: nonEmptyString(page.publishedDate),
		author: nonEmptyString(page.author),
	};
}

/** Format fetched page content as markdown for the model. */
export function formatFetchResult(result: ExaFetchResult): string {
	const lines = [`# ${result.title}`, `URL: ${result.url}`];
	const meta: string[] = [];
	if (result.publishedDate) meta.push(`Published: ${result.publishedDate.slice(0, 10)}`);
	if (result.author) meta.push(`Author: ${result.author}`);
	if (meta.length > 0) lines.push(meta.join(" | "));
	lines.push("", result.content);
	if (result.truncated) {
		lines.push(
			"",
			`[Content truncated to ${result.content.length} characters (original: ${result.totalCharacters}).]`,
		);
	}
	return lines.join("\n");
}

/** Build the actionable error shown when no Exa credential is configured. */
export function missingKeyMessage(agentDir: string): string {
	return (
		"No Exa API key found. Set EXA_API_KEY, add an \"exa\" api_key entry to " +
		`${join(agentDir, "auth.json")}, set exaApiKey in ${join(agentDir, WEB_TOOLS_CONFIG_FILENAME)}, ` +
		`or keep an exa x-api-key header in ${join(agentDir, "mcp.json")}.`
	);
}
