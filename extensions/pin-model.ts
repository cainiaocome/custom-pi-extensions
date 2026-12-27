/**
 * Pin one model for every session.
 *
 * The pinned model is stored in `$PI_CODING_AGENT_DIR/pinned-model.json`
 * (default: `~/.pi/agent/pinned-model.json`):
 *   { "provider": "ollama-cloud", "model": "deepseek-v4.1-flash:1214" }
 *
 * Use `/pin-model` to search for and pick a model (or `/pin-model provider/id`),
 * and `/pin-model off` to unpin. On every session start/resume, the session is
 * switched to the pinned model unless it is already using it.
 *
 * See `docs/pin-model.md` for the full guide.
 */

import type { Api, Model } from "@earendil-works/pi-ai";
import {
	DynamicBorder,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	type Component,
	Container,
	type Focusable,
	fuzzyFilter,
	getSelectPageIndex,
	Input,
	Spacer,
	Text,
} from "@earendil-works/pi-tui";
import {
	buildPickerOptions,
	clearPinnedModel,
	hasCliModelFlag,
	isUnpinArgument,
	loadPinnedModel,
	modelRef,
	type PinnedModel,
	type PickerOption,
	pinnedModelPath,
	resolveModelArgument,
	sameModel,
	savePinnedModel,
} from "../src/pin-model-core.ts";

/**
 * Resolve the config path on every use. `getAgentDir()` must not be cached:
 * `--agent-dir` sets `PI_CODING_AGENT_DIR` after modules have loaded.
 */
function configPath(): string {
	return pinnedModelPath(getAgentDir());
}

/**
 * Searchable model picker for TUI mode. Type to fuzzy-filter the list, use
 * arrows (or PageUp/PageDown) to move, Enter to select, and Esc to cancel.
 */
async function pickModelTui(
	ctx: ExtensionContext,
	title: string,
	options: PickerOption<Model<Api>>[],
	initialIndex = 0,
): Promise<Model<Api> | "unpin" | undefined> {
	const MAX_VISIBLE = 10;

	return ctx.ui.custom<Model<Api> | "unpin" | undefined>((tui, theme, keybindings, done) => {
		const container = new Container();
		container.addChild(new DynamicBorder((str) => theme.fg("accent", str)));
		container.addChild(new Spacer(1));
		container.addChild(new Text(theme.fg("accent", theme.bold(title)), 1, 0));
		container.addChild(new Spacer(1));

		const searchInput = new Input({
			prompt: "Search: ",
			placeholder: "type to filter models",
			placeholderStyle: (text) => theme.fg("dim", text),
		});
		container.addChild(searchInput);
		container.addChild(new Spacer(1));

		const listContainer = new Container();
		container.addChild(listContainer);
		container.addChild(new Spacer(1));
		container.addChild(
			new Text(theme.fg("dim", "type to search • ↑↓ navigate • enter select • esc cancel"), 1, 0),
		);
		container.addChild(new Spacer(1));
		container.addChild(new DynamicBorder((str) => theme.fg("accent", str)));

		let filtered = options;
		let selectedIndex = Math.max(0, Math.min(initialIndex, options.length - 1));

		const updateList = () => {
			listContainer.clear();
			if (filtered.length === 0) {
				listContainer.addChild(new Text(theme.fg("warning", "No matching models"), 1, 0));
				return;
			}

			const startIndex = Math.max(
				0,
				Math.min(selectedIndex - Math.floor(MAX_VISIBLE / 2), filtered.length - MAX_VISIBLE),
			);
			const endIndex = Math.min(startIndex + MAX_VISIBLE, filtered.length);
			for (let i = startIndex; i < endIndex; i++) {
				const option = filtered[i];
				if (!option) continue;
				const isSelected = i === selectedIndex;
				const cursor = isSelected ? theme.fg("accent", "→ ") : "  ";
				const label = isSelected ? theme.fg("accent", option.label) : option.label;
				listContainer.addChild(new Text(`${cursor}${label}`, 1, 0));
			}
			if (startIndex > 0 || endIndex < filtered.length) {
				listContainer.addChild(
					new Text(theme.fg("muted", `  (${selectedIndex + 1}/${filtered.length})`), 1, 0),
				);
			}
		};

		const applyFilter = (query: string) => {
			const trimmed = query.trim();
			filtered = trimmed ? fuzzyFilter(options, trimmed, (option) => option.searchText) : options;
			selectedIndex = trimmed ? 0 : Math.max(0, Math.min(initialIndex, filtered.length - 1));
			updateList();
		};

		updateList();

		const component: Component & Focusable = {
			capturesViewportInput: true,
			get focused() {
				return searchInput.focused;
			},
			set focused(value: boolean) {
				searchInput.focused = value;
			},
			render(width: number) {
				return container.render(width);
			},
			invalidate() {
				container.invalidate();
			},
			handleInput(data: string) {
				const pageIndex = getSelectPageIndex(keybindings, data, selectedIndex, filtered.length, MAX_VISIBLE);

				if (keybindings.matches(data, "tui.select.up")) {
					if (filtered.length === 0) return;
					selectedIndex = selectedIndex === 0 ? filtered.length - 1 : selectedIndex - 1;
					updateList();
				} else if (keybindings.matches(data, "tui.select.down")) {
					if (filtered.length === 0) return;
					selectedIndex = selectedIndex === filtered.length - 1 ? 0 : selectedIndex + 1;
					updateList();
				} else if (pageIndex !== undefined) {
					if (filtered.length === 0 || pageIndex === selectedIndex) return;
					selectedIndex = pageIndex;
					updateList();
				} else if (keybindings.matches(data, "tui.select.confirm")) {
					const selected = filtered[selectedIndex];
					if (selected) {
						done(selected.unpin ? "unpin" : selected.model);
					}
					return;
				} else if (keybindings.matches(data, "tui.select.cancel")) {
					done(undefined);
					return;
				} else {
					const previousQuery = searchInput.getValue();
					searchInput.handleInput(data);
					const query = searchInput.getValue();
					if (query !== previousQuery) applyFilter(query);
				}

				tui.requestRender();
			},
		};

		return component;
	});
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("pin-model", {
		description: "Pin a model for all sessions (and switch this session to it)",
		handler: async (args, ctx) => {
			const arg = args.trim();

			if (isUnpinArgument(arg)) {
				clearPinnedModel(configPath());
				ctx.ui.notify("Pinned model cleared; sessions now keep their own model.", "info");
				return;
			}

			let model: Model<Api> | undefined;
			let pickedUnpin = false;

			if (arg === "") {
				if (!ctx.hasUI) {
					const current = loadPinnedModel(configPath());
					ctx.ui.notify(
						current
							? `Pinned model: ${modelRef(current)}`
							: "No pinned model. Pass a model: /pin-model provider/model",
						"info",
					);
					return;
				}

				const current = loadPinnedModel(configPath());
				// Prefer the session's scoped models (--models / enabledModels) so the
				// picker mirrors /model. ctx.scopedModels is empty when no scope is set.
				const scoped = ctx.scopedModels;
				const available = ctx.modelRegistry.getAvailable();
				const models =
					scoped.length > 0
						? scoped.map((entry) => entry.model)
						: available.length > 0
							? available
							: ctx.modelRegistry.getAll();
				const sorted = [...models].sort((a, b) => modelRef(a).localeCompare(modelRef(b)));

				const title = current
					? `Pin model for all sessions (current: ${modelRef(current)})`
					: "Pin model for all sessions";

				const { options: pickerOptions, currentIndex } = buildPickerOptions(sorted, current);

				if (ctx.mode === "tui") {
					const picked = await pickModelTui(ctx, title, pickerOptions, Math.max(0, currentIndex));
					if (picked === undefined) return;
					if (picked === "unpin") pickedUnpin = true;
					else model = picked;
				} else {
					// RPC and other UI modes cannot host custom components; fall back to
					// the client's plain selector. It has no preselection, so put the
					// current option first.
					const orderedOptions =
						currentIndex > 0
							? [pickerOptions[currentIndex]!, ...pickerOptions.filter((_, index) => index !== currentIndex)]
							: pickerOptions;
					const byLabel = new Map<string, PickerOption<Model<Api>>>();
					for (const option of orderedOptions) byLabel.set(option.label, option);
					const choice = await ctx.ui.select(
						title,
						orderedOptions.map((option) => option.label),
					);
					if (choice === undefined) return;
					const chosen = byLabel.get(choice);
					if (chosen?.unpin) pickedUnpin = true;
					else model = chosen?.model;
				}
			} else {
				const resolved = resolveModelArgument(ctx.modelRegistry.getAll(), arg);
				if (!resolved.model) {
					ctx.ui.notify(resolved.error ?? `Model "${arg}" not found.`, "warning");
					return;
				}
				model = resolved.model;
			}

			if (pickedUnpin) {
				clearPinnedModel(configPath());
				ctx.ui.notify("Pinned model cleared; sessions now keep their own model.", "info");
				return;
			}
			if (!model) return;

			const success = await pi.setModel(model);
			if (!success) {
				ctx.ui.notify(`No credentials for ${modelRef(model)}; pin was not saved.`, "warning");
				return;
			}

			savePinnedModel(configPath(), { provider: model.provider, model: model.id });
			ctx.ui.notify(`Pinned model: ${modelRef(model)}. Every resumed session will use it.`, "info");
		},
	});

	pi.on("session_start", async (event, ctx) => {
		const pin: PinnedModel | undefined = loadPinnedModel(configPath());
		if (!pin) return;

		// Respect an explicit `--model` CLI override for this process.
		if (hasCliModelFlag()) return;

		let target = ctx.modelRegistry.find(pin.provider, pin.model);
		if (!target) {
			// After /reload, extension providers are re-registered before their stored
			// catalogs finish loading. Refresh from the local model store (no network)
			// and try again before giving up.
			try {
				await ctx.modelRegistry.refresh({ allowNetwork: false, providers: [pin.provider] });
			} catch (error) {
				console.error("[pin-model] model catalog refresh failed:", error);
			}
			target = ctx.modelRegistry.find(pin.provider, pin.model);
		}
		if (!target) {
			ctx.ui.notify(
				`Pinned model ${modelRef(pin)} is not available${event.reason ? ` (${event.reason})` : ""}.`,
				"warning",
			);
			return;
		}

		if (ctx.model && sameModel(ctx.model, target)) return;

		const success = await pi.setModel(target);
		if (!success) {
			ctx.ui.notify(`No credentials for pinned model ${modelRef(target)}.`, "warning");
			return;
		}
		ctx.ui.notify(`Pinned model applied: ${modelRef(target)}`, "info");
	});
}
