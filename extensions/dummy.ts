/**
 * Intentionally minimal dummy extension used to demonstrate excluding an
 * extension from a package in `settings.json`.
 *
 * To exclude it while loading the rest of this package, use the package object
 * form in `~/.pi/agent/settings.json`:
 *
 *   {
 *     "source": "git:github.com/cainiaocome/custom-pi-extensions",
 *     "extensions": ["!extensions/dummy.ts"]
 *   }
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function dummyExtension(pi: ExtensionAPI): void {
	pi.registerCommand("dummy", {
		description: "Dummy extension command used to verify that extension exclusion works.",
		handler: async (_args, ctx) => {
			ctx.ui.notify("Dummy extension is loaded.", "info");
		},
	});
}
