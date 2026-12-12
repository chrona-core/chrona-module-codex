import { createOutput } from "@chrona-org/provider-kit/shell/output";
import { mkdir, realpath } from "node:fs/promises";
import { homedir, hostname, platform } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { providerModelsV1 } from "@chrona-org/provider-kit/contracts";
import { createCodexDriver } from "@chrona-org/provider-kit/drivers/codex";
import { createModelCache, createOperations, digestOf, openTranscriptStore, ProviderError, redact, runtimeBridge,
  type AgentSession, type RemoteOutcome, type RuntimeCall } from "@chrona-org/provider-kit";
import { createDirectoryBrowser } from "@chrona-org/provider-kit/transport/directories";
import { fileReadArgs, readBoundedFile } from "@chrona-org/provider-kit/transport/files";
import { createPreviewBridge, readPreview } from "@chrona-org/provider-kit/transport/preview-bridge";
import { directoryArgs } from "@chrona-org/provider-kit/transport/remote-protocol";
import { endpoints, registration } from "./schema";

const runOptions = z.strictObject({ model: z.string().min(1).max(500).optional(), thinking: z.string().max(64).optional() });
const healthState = (error: string | null) => ({ name: "Codex", supportsRunModel: true, complete: false, sandboxed: true, available: error === null, error });
const diagnostic = (event: string, error: unknown) => console.error(JSON.stringify({ component: "codex", event, error: redact(String(error), [], 300) }));

export async function createApplication(data: string, call: RuntimeCall, { command = Bun.which("codex") ?? "", helperPath = process.env.CHRONA_PROCESS_HELPER, home = homedir() } = {}) {
  await mkdir(data, { recursive: true, mode: 0o700 });
  const root = await realpath(data);
  const workspace = join(root, "workspaces"), receipts = join(root, "receipts");
  await Promise.all([mkdir(workspace, { recursive: true, mode: 0o700 }), mkdir(receipts, { recursive: true, mode: 0o700 })]);
  const driver = createCodexDriver({ command, workspace, receipts, helperPath });
  const operations = createOperations(join(data, "operations.sqlite"));
  const bridge = runtimeBridge(call);
  const models = createModelCache<z.infer<typeof providerModelsV1>>();
  const previews = createPreviewBridge();
  const directories = await createDirectoryBrowser(home);
  type Active = { session: Promise<AgentSession | undefined>; partial: string; thinking?: true; sessionDir: string; done: Promise<void> };
  const active = new Map<string, Active>();
  let auth: { until: number; result: Promise<string | null> } | undefined;
  let closing = false;
  let registered = false;

  async function register() {
    await call("agent.register", registration);
    registered = true;
  }
  async function health(force = false) {
    if (!command) return healthState("找不到 Codex CLI。请在 Chrona 主机安装 Codex 并重启该模块。");
    const state = await driver.health();
    if (!state.available) return healthState(state.error ?? "Codex 进程监督不可用");
    if (force || !auth || auth.until <= Date.now()) {
      const result = driver.authenticated().then(authenticated => authenticated ? null : "请在 Chrona 主机以服务用户运行 codex login。", error => {
        diagnostic("account_probe_failed", error);
        return "无法检查 Codex 登录状态，请确认本机 CLI 能启动 app-server。";
      });
      auth = { until: Date.now() + 15_000, result };
    }
    return healthState(await auth.result);
  }
  async function settle(id: string, outcome: RemoteOutcome, callbackId?: string) {
    if (operations.status(id).outcome) return;
    operations.record(id, { kind: "settled", outcome });
    if (callbackId) await bridge.event(callbackId, { kind: "settled", operationId: id, outcome });
  }
  async function status(id: string) {
    const state = operations.status(id);
    if (state.outcome || active.has(id)) return state;
    if (!operations.cancelPending(id, true)) {
      const outcome = await driver.recoverStop?.(operations.launchId(id));
      if (outcome) await settle(id, outcome);
    }
    return operations.status(id);
  }
  function start(raw: unknown) {
    const request = endpoints.start.input.parse(raw);
    const { operationId: id, callbacks, cwd, sessionDir, sessionId, deadline, prompt, systemPrompt, model } = request;
    const options = runOptions.safeParse(request.providerOptions ?? {});
    if (closing) throw new ProviderError("conflict", "Codex module is stopping");
    if (!operations.claim(id, digestOf(request))) return { operationId: id };
    const entry: Active = { session: Promise.resolve(undefined), partial: "", sessionDir, done: Promise.resolve() };
    active.set(id, entry);
    let sequence = 0;
    const output = callbacks ? createOutput(value => bridge.event(callbacks, { kind: "output", value }),
      error => diagnostic("output_delivery_failed", error)) : undefined;
    entry.session = Promise.resolve().then(async () => {
      const error = !options.success ? "Invalid Codex model or thinking options"
        : model && options.data.model && model !== options.data.model ? "Codex model conflicts with the admitted model"
        : (await health()).error;
      if (error) {
        await settle(id, { outcome: "unavailable", sessionId: null, error }, callbacks);
        return undefined;
      }
      if (operations.status(id).outcome) return undefined;
      return driver.startSession({ operationId: id, contextKey: digestOf(sessionDir), cwd, sessionId, deadline, prompt, systemPrompt,
        images: request.images, model: model ?? options.data?.model, providerOptions: options.success && options.data.thinking ? { thinking: options.data.thinking } : undefined,
        tools: (request.tools ?? []).map(({ reference: _reference, ...tool }) => tool) }, event => {
        if (event.kind === "live_partial") {
          entry.partial = redact(event.text, [], 24_000);
          entry.thinking = event.thinking;
          if (!event.thinking) output?.snapshot(event.text);
        }
        if (event.kind === "transcript_item") {
          const store = openTranscriptStore(sessionDir, [], "codex-transcript.sqlite");
          try { store.append(id, ++sequence, event.item); } finally { store.close(); }
        }
      }, launchId => operations.markLaunched(id, launchId), undefined, (value, signal) => bridge.question(callbacks, value, signal, diagnostic), bridge.turn(callbacks, request.tools));
    });
    entry.done = entry.session.then(async session => {
      if (session) {
        const outcome = await session.done;
        await output?.close();
        await settle(id, outcome, callbacks);
      }
    }).catch(async error => {
      diagnostic("operation_failed", error);
      if (operations.cancelPending(id, true)) {
        const { outcome } = operations.status(id);
        if (outcome) await bridge.event(callbacks, { kind: "settled", operationId: id, outcome });
      }
    }).catch(error => diagnostic("settlement_delivery_failed", error)).finally(() => active.delete(id));
    return { operationId: id };
  }
  async function abort(id: string) {
    if (operations.cancelPending(id, true)) return { requested: true };
    if ((await status(id)).outcome) return { requested: true };
    const session = await active.get(id)?.session;
    if (!session && !operations.status(id).outcome) throw new ProviderError("unknown", "Codex stop is unconfirmed");
    await session?.abort();
    return { requested: true };
  }
  async function inspect(raw: unknown) {
    const { query, version, args, operationId } = endpoints.inspect.input.parse(raw);
    if (operationId || version !== 1 && !(query === "preview" && version === 2)) throw new ProviderError("invalid", "Unsupported Codex inspection");
    switch (query) {
      case "environment":
        z.strictObject({}).parse(args);
        return { query, version, data: { locality: "local", hostId: "local", hostName: hostname(), driver: "codex", driverLabel: "Codex",
          platform: platform(), homeDir: directories.homeDir, defaultCwd: directories.defaultCwd, directoryPolicy: directories.policy } };
      case "directories": {
        const { path, includeHidden } = directoryArgs.parse(args);
        return { query, version, data: await directories.list(path, includeHidden) };
      }
      case "file":
        return { query, version, data: await readBoundedFile(directories, fileReadArgs.parse(args)) };
      case "preview":
        return { query, version, data: await previews.inspect(version, args, (input, signal) => readPreview(directories, input, signal)) };
      case "models": {
        const { cursor } = z.strictObject({ cursor: z.string().min(1).max(600).optional() }).parse(args);
        return { query, version, data: await models.read("codex", cursor,
          async next => providerModelsV1.parse(await driver.listModels(next)), error => diagnostic("models_unavailable", error)) };
      }
      default: throw new ProviderError("invalid", "Unsupported Codex inspection");
    }
  }

  return {
    async activate() { registered = false; await register(); },
    resume() { /* The kernel reads the original operation status after restart. */ },
    async refresh() { if (!registered) await register(); },
    async stop() {
      closing = true;
      previews.stop();
      const pending = [...active];
      await Promise.allSettled(pending.map(async ([id, entry]) => {
        try { await abort(id); } catch (error) { diagnostic("shutdown_stop_failed", error); }
        await entry.done;
      }));
      await driver.closeIdle();
      operations.close();
    },
    async handle(name: keyof typeof endpoints, raw: unknown) {
      switch (name) {
        case "health": endpoints.health.input.parse(raw); return health();
        case "start": return start(raw);
        case "status": return status(endpoints.status.input.parse(raw).operationId);
        case "abort": return abort(endpoints.abort.input.parse(raw).operationId);
        case "release": operations.release(endpoints.release.input.parse(raw).operationId); return { released: true };
        case "inject": {
          const { operationId, message, images } = endpoints.inject.input.parse(raw);
          if (images?.length) throw new ProviderError("invalid", "Codex inject supports text only");
          const session = await active.get(operationId)?.session;
          if (!session || operations.status(operationId).outcome) throw new ProviderError("conflict", "Codex turn is inactive");
          await session.inject(message);
          return { accepted: true };
        }
        case "transcript": {
          const { sessionDir, runId, limit, page, cursor } = endpoints.transcript.input.parse(raw);
          const store = openTranscriptStore(sessionDir, [], "codex-transcript.sqlite");
          try {
            if (page) return store.page(limit, cursor);
            const entry = runId ? active.get(runId) : undefined;
            const partial = entry && entry.sessionDir === sessionDir ? entry.partial : "";
            if (!partial) return store.tail(limit);
            return [...(limit > 1 ? store.tail(limit - 1) : []), { id: runId, at: new Date().toISOString(), kind: "text", text: partial, partial: true, ...(entry?.thinking ? { thinking: true } : {}) }];
          } finally { store.close(); }
        }
        case "inspect": return inspect(raw);
        case "settings": {
          endpoints.settings.input.parse(raw);
          const result = await health(true);
          return { version: 1, sections: [], values: {}, banners: [{ tone: result.available ? "success" : "warning",
            text: result.error ?? "本机 Codex CLI 已就绪，可在 Chat 选择 Codex。" }] };
        }
      }
    },
  };
}
