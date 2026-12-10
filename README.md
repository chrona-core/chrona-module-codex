# Chrona Local Codex Provider

The standalone `codex` module uses `codex app-server` on the Chrona host for streamed replies to text and image prompts, model and reasoning effort selection, thread resumption, turn steering, and interruption. Local execution uses a workspace-write sandbox. Codex approval requests and ordinary user input appear in the Chrona Chat thread. Users can allow a request once, decline it, or stop the turn where supported. Additional permissions apply to the current turn. Chrona tools and restricted delegation are currently unavailable.

1. Ensure the system user running Chrona can find `codex` on `PATH`, then run `codex login` as that user. The module uses the CLI's authentication. If the service cannot find `codex`, put the absolute executable path in the `codex-command` file in the module's data directory.
2. Install and activate `dist/module/` through the Chrona app lifecycle. If the distribution bundles `modules/codex/`, you can also install it and select it as the default Provider in `chrona setup`.
3. Confirm Codex is ready in Web's Provider settings, then select **Codex** in a new Chat conversation.

Development requires sibling checkouts of `Chrona`, `chrona-provider-kit`, and `chrona-module-pi`. The Pi repository supplies the release material builder. Codex processes use the guardian supplied by the Chrona host. On Linux, the module can read the guardian's durable stop receipts after its process restarts.

```sh
bun install --frozen-lockfile
bun run typecheck
bun run build
bun test application.test.ts
```

When preparing a Git release for Store, run `bun run build --release`. Commit the generated root material, including its manifest and checksums, with the source revision used for the build. Chrona verifies the packaged bundles at install time. Development checkouts of sibling repositories are needed only on the build machine.
