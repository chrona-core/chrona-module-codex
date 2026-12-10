import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { chrona, ModelError, on, onDisconnect, type CallTarget } from "chrona";
import { mountProviderRuntime } from "../chrona-provider-kit/src";
import { createApplication } from "./application";
import { endpoints } from "./schema";

// The SDK connection can receive activation before the runtime has finished reading its settings.
const activation = Promise.withResolvers<() => Promise<Record<string, never>>>();
on("activated", async () => (await activation.promise)());

const configured = await readFile(join(chrona.paths.data, "codex-command"), "utf8").then(value => value.trim(), error => {
  if (error.code === "ENOENT") return undefined;
  throw error;
});
if (configured !== undefined && !isAbsolute(configured)) throw new Error("codex-command must contain an absolute executable path");
const app = await createApplication(chrona.paths.data, (target, args) => chrona.call(target as CallTarget, args), { command: configured });
mountProviderRuntime({
  sdk: { chrona, ModelError, onActivated: activation.resolve, onTool: handler => on("tool", handler), onDisconnect },
  component: "codex", endpoints, app,
});
