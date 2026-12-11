# Chrona Local Codex Provider

The standalone `codex` module uses `codex app-server` on the Chrona host for streamed replies to text and image prompts, model and reasoning effort selection, thread resumption, turn steering, and interruption. Local execution uses a workspace-write sandbox. Codex approval requests and ordinary user input appear in the Chrona Chat thread. Users can allow a request once, decline it, or stop the turn where supported. Additional permissions apply to the current turn. The Chrona turn plugin registers the tools authorized for each Run and fetches its system instructions before generation. Restricted delegation remains unavailable.

1. Ensure the system user running Chrona can find `codex` on `PATH`, then run `codex login` as that user. The module uses the CLI's authentication. If the service cannot find `codex`, put the absolute executable path in the `codex-command` file in the module's data directory.
2. Install and activate `dist/module/` through the Chrona app lifecycle. If the distribution bundles `modules/codex/`, you can also install it and select it as the default Provider in `chrona setup`.
3. Make Node.js available to the same service profile. For a manually managed service, run `codex plugin marketplace add /absolute/path/to/native-plugin` and install and enable `chrona-turn@chrona-local` version `1.0.0` in `/plugins`. For a Nix-managed service, declare the plugin install and loading path in the service's Nix configuration. Review and trust the plugin's `UserPromptSubmit` hook in `/hooks`. Chrona checks the installed plugin, hook trust, and per-turn tool catalog when starting or resuming a conversation.
4. Confirm Codex is ready in Web's Provider settings, then select **Codex** in a new Chat conversation.

Builds resolve the locked `@chrona` and `@chrona-org` packages through an npm-compatible registry. Type checking uses the Chrona SDK declarations under `.chrona/chrona/`, which Author provides in exported workspaces. Codex processes use the guardian supplied by the Chrona host. On Linux, the module can read the guardian's durable stop receipts after its process restarts.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
bun test application.test.ts
```

When preparing a Git release for Store, run `bun run build --release`. Commit the generated root material, including its manifest and checksums, with the source revision used for the build. The material includes the editable TypeScript, lockfile, build recipe and generated artifacts. Chrona uses the recipe to build Git releases.
