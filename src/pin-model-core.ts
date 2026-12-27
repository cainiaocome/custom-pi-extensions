/**
 * Pure, testable logic for the pin-model extension.
 *
 * The extension entry point only wires commands, events, and the TUI picker;
 * everything that can be exercised without a Pi runtime lives here.
 */

import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface PinnedModel {
	provider: string;
	model: string;
}

/** The subset of a Pi model needed to identify and describe it. */
export interface ModelLike {
	provider: string;
	id: string;
	name?: string;
	label?: string;
}

export const PINNED_MODEL_FILENAME = "pinned-model.json";
export const UNPIN_LABEL = "Unpin (stop forcing a model)";

export interface PickerOption<T extends ModelLike = ModelLike> {
	label: string;
	searchText: string;
	model?: T;
	unpin?: boolean;
}

/** Resolve the pinned-model file inside a Pi agent directory. */
export function pinnedModelPath(agentDir: string): string {
	return join(agentDir, PINNED_MODEL_FILENAME);
}

/** Stable "provider/id" reference for a model or a stored pinned-model record. */
export function modelRef(model: Pick<ModelLike, "provider" | "id"> | PinnedModel): string {
	return `${model.provider}/${"id" in model ? model.id : model.model}`;
}

export function sameModel(
	a: Pick<ModelLike, "provider" | "id">,
	b: Pick<ModelLike, "provider" | "id">,
): boolean {
	return a.provider === b.provider && a.id === b.id;
}

/**
 * Validate a decoded `pinned-model.json` value. Both fields must be non-empty
 * strings; surrounding whitespace is trimmed.
 */
export function parsePinnedModel(raw: unknown): PinnedModel | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const record = raw as Record<string, unknown>;
	const provider = typeof record.provider === "string" ? record.provider.trim() : "";
	const model = typeof record.model === "string" ? record.model.trim() : "";
	if (!provider || !model) return undefined;
	return { provider, model };
}

/**
 * Read and validate the pinned model. A missing file is normal and returns
 * undefined silently; malformed files are reported through `onError`.
 */
export function loadPinnedModel(
	configPath: string,
	onError: (message: string, error: unknown) => void = (message, error) => console.error(message, error),
): PinnedModel | undefined {
	try {
		const raw: unknown = JSON.parse(readFileSync(configPath, "utf8"));
		return parsePinnedModel(raw);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			onError(`[pin-model] failed to read ${configPath}:`, error);
		}
		return undefined;
	}
}

/**
 * Persist the pinned model with owner-only permissions (0700 dir, 0600 file).
 */
export function savePinnedModel(configPath: string, pin: PinnedModel): void {
	mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
	writeFileSync(configPath, `${JSON.stringify(pin, null, 2)}\n`, { mode: 0o600 });
	chmodSync(configPath, 0o600);
}

/** Remove the pinned-model file. Missing files are ignored. */
export function clearPinnedModel(configPath: string): void {
	rmSync(configPath, { force: true });
}

/** True when the user passed an explicit `--model`/`--model=...` before `--`. */
export function hasCliModelFlag(argv: readonly string[] = process.argv): boolean {
	const separator = argv.indexOf("--");
	const args = separator === -1 ? argv : argv.slice(0, separator);
	return args.some((arg) => arg === "--model" || arg.startsWith("--model="));
}

export function modelSearchText(model: ModelLike): string {
	return [model.provider, model.id, modelRef(model), model.name, model.label].filter(Boolean).join(" ");
}

export function isUnpinArgument(arg: string): boolean {
	return ["off", "clear", "none", "unpin"].includes(arg.trim().toLowerCase());
}

export interface ResolveModelResult<T extends ModelLike> {
	model?: T;
	error?: string;
}

/**
 * Resolve a `/pin-model <arg>` argument against the current model catalog:
 * exact `provider/id`, unique bare id, or substring/fuzzy match.
 */
export function resolveModelArgument<T extends ModelLike>(
	models: readonly T[],
	arg: string,
): ResolveModelResult<T> {
	const query = arg.trim();
	const exactRef = models.find((m) => modelRef(m) === query);
	if (exactRef) return { model: exactRef };

	const byId = models.filter((m) => m.id === query);
	if (byId.length === 1) return { model: byId[0] };
	if (byId.length > 1) {
		return {
			error: `Multiple providers offer "${query}": ${byId
				.map((m) => modelRef(m))
				.sort()
				.join(", ")}. Use provider/model.`,
		};
	}

	const lower = query.toLowerCase();
	const fuzzy = models.filter((m) => {
		const ref = modelRef(m).toLowerCase();
		return ref.includes(lower) || m.id.toLowerCase().includes(lower) || (m.name ?? "").toLowerCase().includes(lower);
	});
	if (fuzzy.length === 1) return { model: fuzzy[0] };
	if (fuzzy.length > 1) {
		const sorted = [...fuzzy].sort((a, b) => modelRef(a).localeCompare(modelRef(b)));
		return {
			error: `Ambiguous model "${query}": ${sorted
				.slice(0, 8)
				.map((m) => modelRef(m))
				.join(", ")}${sorted.length > 8 ? ", ..." : ""}. Use provider/model.`,
		};
	}
	return { error: `Model "${query}" not found. Use /model to see available models.` };
}

/**
 * Build searchable picker entries for the current model list. When a model is
 * already pinned, annotate it and append an explicit unpin entry.
 */
export function buildPickerOptions<T extends ModelLike>(
	models: readonly T[],
	current?: PinnedModel,
): { options: PickerOption<T>[]; currentIndex: number } {
	const currentIndex = current
		? models.findIndex((m) => m.provider === current.provider && m.id === current.model)
		: -1;
	const options: PickerOption<T>[] = models.map((model, index) => {
		const ref = modelRef(model);
		const baseLabel = model.name && model.name !== model.id ? `${ref} — ${model.name}` : ref;
		return {
			label: index === currentIndex ? `${baseLabel} (current)` : baseLabel,
			searchText: modelSearchText(model),
			model,
		};
	});
	if (current) {
		options.push({
			label: UNPIN_LABEL,
			searchText: `${UNPIN_LABEL} unpin clear none stop forcing model`,
			unpin: true,
		});
	}
	return { options, currentIndex };
}
