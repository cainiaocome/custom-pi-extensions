/**
 * One-shot compaction alarm.
 *
 * Arm with `/compact-after` (optionally followed by custom summary instructions)
 * before starting a long task. The next time Pi fully settles, the extension
 * compacts the session once and disarms itself. `/compact-after cancel`
 * disarms an armed alarm, and `/compact-after status` reports its state.
 *
 * See `docs/compact-after.md` for usage and behavior.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { parseCompactAfterCommand } from "../src/compact-after-core.ts";

const STATUS_KEY = "compact-after";

export default function (pi: ExtensionAPI) {
	let armed = false;
	let instructions: string | undefined;

	pi.registerCommand("compact-after", {
		description: "Compact once after the next agent run settles (optional: cancel, status, or summary instructions)",
		handler: async (args, ctx) => {
			const command = parseCompactAfterCommand(args);

			if (command.action === "status") {
				ctx.ui.notify(
					armed
						? `Compaction alarm is armed${instructions ? ` (instructions: ${instructions})` : ""}.`
						: "No compaction alarm is armed.",
					"info",
				);
				return;
			}

			if (command.action === "cancel") {
				armed = false;
				instructions = undefined;
				ctx.ui.setStatus(STATUS_KEY, undefined);
				ctx.ui.notify("Compaction alarm cancelled.", "info");
				return;
			}

			armed = true;
			instructions = command.instructions;
			ctx.ui.setStatus(STATUS_KEY, "compact when done");
			ctx.ui.notify(
				command.instructions
					? `Compaction alarm armed for the next completed run (instructions: ${command.instructions}).`
					: "Compaction alarm armed for the next completed run.",
				"info",
			);
		},
	});

	pi.on("agent_settled", (_event, ctx) => {
		if (!armed) return;

		// Consume the alarm before compacting so compaction can never re-trigger it.
		const pendingInstructions = instructions;
		armed = false;
		instructions = undefined;
		ctx.ui.setStatus(STATUS_KEY, undefined);

		ctx.ui.notify("Compaction alarm fired; compacting session.", "info");
		ctx.compact({
			customInstructions: pendingInstructions,
			onComplete: (result) => {
				ctx.ui.notify(
					`Compaction completed (${result.tokensBefore} → ${result.estimatedTokensAfter ?? "?"} tokens).`,
					"info",
				);
			},
			onError: (error) => {
				ctx.ui.notify(`Compaction failed: ${error.message}`, "error");
			},
		});
	});
}
