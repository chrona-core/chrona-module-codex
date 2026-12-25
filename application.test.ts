import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, realpath, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { agentProviderRegisterInput, runtimeEventSchema } from "@chrona-org/provider-kit/contracts";
import { buildProcessHelper } from "../Chrona/packages/process/scripts/build-helper";
import { createApplication } from "./application";
import { endpoints } from "./schema";
import { moduleContext } from "../Chrona/packages/kernel/src/modules/module-context";
import { buildGeneration } from "../Chrona/packages/kernel/src/modules/generation-store";
import { activateGeneration } from "../Chrona/packages/kernel/src/modules/module-generation";
import { createScriptSandbox } from "../Chrona/packages/host/src/runtime/script-sandbox";
import { testDb } from "../Chrona/packages/kernel/src/__testing__/test-db";
import { listAgentProviders, callProviderEndpoint, selectAgentProvider } from "../Chrona/packages/kernel/src/agent/agent-provider";
import { resolveExternalRelease } from "../Chrona/packages/kernel/src/modules/module-release";
import { snapshotModuleMaterial, storeVersionMaterial } from "../Chrona/packages/kernel/src/modules/module-artifacts";
import { moduleSupervisor } from "../Chrona/packages/kernel/src/modules/module-supervisor";
import { registerSystemModules } from "../Chrona/packages/kernel/src/system/system-modules";
import { registerLocalRuntime, startLocalProvider } from "../Chrona/packages/kernel/src/execution/local-runtime";
import { createProviderChannel, createProviderControl } from "../Chrona/packages/kernel/src/agent/provider-channel";
import { liveRuns } from "../Chrona/packages/kernel/src/execution/runs";
import type { Prisma } from "@chrona/db";
import type { StewardPorts } from "../Chrona/packages/kernel/src/ports";
import "../Chrona/packages/kernel/src/modules/module-effects";

const threadId = "00000000-0000-4000-8000-000000000001";
const fixture = `#!${process.execPath}
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
if (process.env.CHRONA_IPC_TOKEN || process.argv[2] !== 'app-server') process.exit(9);
const threadId = ${JSON.stringify(threadId)}, itemId = 'item';
let turnId;
let resumed = false;
let approval = 0;
const permissions = { network: { enabled: true } };
const approvals = [
  ['item/commandExecution/requestApproval', { command: 'printf approved', cwd: process.cwd(), availableDecisions: ['accept', 'decline', 'cancel'] }, { decision: 'accept' }],
  ['item/fileChange/requestApproval', {}, { decision: 'decline' }],
  ['item/permissions/requestApproval', { cwd: process.cwd(), permissions }, { permissions, scope: 'turn' }],
  ['item/tool/requestUserInput', { questions: [{ id: 'color', header: 'Choose a color', question: 'Which color?', options: [{ label: 'Blue', description: 'Use blue' }] }] }, { answers: { color: { answers: ['Blue'] } } }],
  ['item/commandExecution/requestApproval', { command: 'printf cancelled' }, { decision: 'cancel' }],
  ['item/tool/requestUserInput', { autoResolutionMs: 700, questions: [{ id: 'expire', header: 'Expiring input', question: 'Will time out' }] }, { answers: {} }],
];
const send = data => console.log(JSON.stringify(data));
const notify = (method, params) => send({ method, params: { threadId, ...params } });
const reply = (id, result) => send({ id, result });
const requestApproval = () => {
  const [method, params] = approvals[approval];
  send({ id: 'approval-' + approval, method, params: { ...params, threadId, turnId, itemId: 'approval-item', startedAtMs: Date.now() } });
};
let interactive = false, ignoresInterrupt = false, awaitingUnload = false;
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id, result, error } = JSON.parse(line);
  if (method === 'initialize') { interactive = params.capabilities?.experimentalApi === true; reply(id, {}); }
  else if (method === 'account/read') reply(id, { requiresOpenaiAuth: true, account: existsSync('logged-in') ? { type: 'fixture-account' } : null });
  else if (method === 'hooks/list') reply(id, { data: [{ hooks: [{ pluginId: 'chrona-turn@chrona-local', eventName: 'userPromptSubmit', enabled: true,
    trustStatus: 'trusted', command: 'node "fixture/chrona-turn/1.0.0/bridge.mjs" codex' }] }] });
  else if (method === 'mcpServerStatus/list') reply(id, { data: [{ pluginId: 'chrona-turn@chrona-local', name: 'chrona', tools: {} }] });
  else if (method === 'config/mcpServer/reload') reply(id, {});
  else if (method === 'thread/unsubscribe') {
    if (params.threadId !== threadId) process.exit(20);
    reply(id, { status: 'unsubscribed' });
    awaitingUnload = true;
    notify('thread/closed', { threadId: 'other-thread' });
    setTimeout(() => { awaitingUnload = false; notify('thread/closed', {}); }, 30);
  }
  else if (method === 'model/list') reply(id, { nextCursor: null, data: [{ model: 'fixture', displayName: 'Fixture', isDefault: true,
    hidden: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] });
  else if (method === 'thread/start' || method === 'thread/resume') {
    if (params.cwd !== process.cwd() || params.sandbox !== 'workspace-write' || params.approvalPolicy !== 'on-request' || params.approvalsReviewer !== 'user' || !interactive || params.model !== 'fixture') process.exit(10);
    resumed = method === 'thread/resume';
    if (resumed && (awaitingUnload || params.threadId !== threadId)) process.exit(11);
    if (resumed && existsSync('native-session-missing')) send({ id, error: { code: -32602 } });
    else reply(id, { thread: { id: threadId } });
  } else if (method === 'turn/start') {
    if (params.effort !== 'low') process.exit(12);
    ignoresInterrupt = params.input[0].text === 'Ignore interrupt';
    if (params.input[0].text === 'Start fixture' && (params.input[1]?.type !== 'image' || params.input[1].url !== 'data:image/png;base64,Zml4dHVyZQ==')) process.exit(16);
    if (turnId) notify('turn/completed', { turn: { id: turnId, status: 'interrupted' } });
    turnId = randomUUID();
    const turn = { id: turnId, status: 'inProgress' };
    appendFileSync('codex-turn-pids', JSON.stringify({ pid: process.pid, guardian: process.ppid }) + '\\n');
    notify('turn/started', { turn });
    notify('item/agentMessage/delta', { turnId, itemId, delta: resumed ? 'Resumed' : 'Started' });
    reply(id, { turn });
    if (params.input[0].text === 'Approvals') requestApproval();
  } else if (typeof id === 'string' && id.startsWith('approval-')) {
    if (id !== 'approval-' + approval || JSON.stringify(result) !== JSON.stringify(approvals[approval][2])) process.exit(17);
    approval++;
    if (approval === 1) notify('item/started', { turnId, item: { id: 'approval-item', type: 'fileChange', changes: [{ path: 'notes.md', kind: { type: 'update' } }] } });
    if (approval < approvals.length) requestApproval();
    else {
      send({ id: 'wrong-thread', method: 'item/commandExecution/requestApproval', params: { threadId: 'other', turnId } });
      send({ id: 'withdrawn', method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: 'withdrawn', command: 'printf withdrawn' } });
    }
  } else if (id === 'wrong-thread') {
    if (error?.code !== -32601) process.exit(18);
  } else if (id === 'withdrawn') process.exit(19);
  else if (method === 'turn/steer') {
    if (params.expectedTurnId !== turnId) process.exit(13);
    reply(id, { turnId });
    if (params.input[0].text === 'Host reply' && approval === approvals.length) notify('serverRequest/resolved', { requestId: 'withdrawn' });
    notify('item/completed', { turnId, item: { type: 'agentMessage', id: itemId, text: 'Before steer' } });
    notify('item/completed', { turnId, item: { type: 'userMessage', id: 'steered', content: params.input } });
    notify('item/completed', { turnId, item: { type: 'reasoning', id: 'summary', summary: ['Updated approach'] } });
    notify('item/completed', { turnId, item: { type: 'agentMessage', id: 'answer', text: params.input[0].text } });
    notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
  } else if (method === 'turn/interrupt') {
    if (params.turnId !== turnId) process.exit(14);
    reply(id, {});
    if (!ignoresInterrupt) notify('turn/completed', { turn: { id: turnId, status: 'interrupted' } });
  }
}
`;

function testGuardian(root: string) {
  const prebuilt = join(import.meta.dir, `../Chrona/packages/process/bin/${process.platform}-${process.arch}/chrona-process-guardian`);
  return access(prebuilt).then(() => prebuilt, () => buildProcessHelper(join(root, "guardian")));
}

async function observe<T>(read: () => Promise<T>, ready: (value: T) => boolean) {
  const end = Date.now() + 5000;
  do {
    const value = await read();
    if (ready(value)) return value;
    await Bun.sleep(20);
  } while (Date.now() < end);
  throw new Error("Codex state did not become observable");
}

test("[CODEX-001] [KERNEL-208] Codex propagates registration failures and waits for the next register event", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await mkdtemp(join(tmpdir(), "chrona-codex-register-"));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const failure = new Error("registration unavailable");
  const registrations: string[] = [];
  const app = await createApplication(root, async (target, args) => {
    expect(target).toBe("agent.register");
    registrations.push(agentProviderRegisterInput.parse(args).id);
    if (registrations.length === 1) throw failure;
    return {};
  }, { command: "", home: root });
  cleanup.defer(() => app.stop());
  await expect(app.activate()).rejects.toBe(failure);
  await app.refresh();
  expect(await app.handle("health", {})).toMatchObject({ available: false });
  expect(registrations).toEqual(["codex"]);
  await app.activate();
  expect(registrations).toEqual(["codex", "codex"]);
});

test.skipIf(process.platform === "win32")("[CODEX-001] [CODEX-002] [CODEX-003] [CODEX-005] local Codex reports authentication, persists history, and confirms an interrupted turn", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await realpath(await mkdtemp(join(tmpdir(), "chrona-codex-local-")));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "data"), command = join(root, "codex"), sessionDir = join(root, "session");
  const helperPath = await testGuardian(root);
  await writeFile(command, fixture, { mode: 0o700 });
  const registered: string[] = [], events: unknown[] = [];
  const open = (options = { command, helperPath, home: root }) => createApplication(data, async (target, args) => {
    if (target === "agent.register") registered.push(agentProviderRegisterInput.parse(args).id);
    else if (target === "runtime-callback.event") events.push(runtimeEventSchema.parse(args.event));
    else throw new Error(`Unexpected call ${target}`);
    return {};
  }, options);
  let app = await open({ command: "", helperPath, home: root });
  expect(await app.handle("health", {})).toMatchObject({ available: false, error: expect.stringContaining("CLI") });
  await app.stop();
  app = await open();
  cleanup.defer(() => app.stop());
  await app.activate();
  expect(registered).toEqual(["codex"]);
  expect(await app.handle("health", {})).toMatchObject({ available: false, error: expect.stringContaining("codex login") });
  await writeFile(join(data, "workspaces", "logged-in"), "");
  expect(endpoints.settings.output.parse(await app.handle("settings", {}))).toMatchObject({ banners: [{ tone: "success" }] });
  expect(await app.handle("inspect", { query: "environment", version: 1 })).toMatchObject({ data: { locality: "local", hostId: "local" } });
  expect(await app.handle("inspect", { query: "models", version: 1 })).toMatchObject({ data: { defaultModel: "fixture" } });
  const start = async (sessionId: string | null, dir = sessionDir, deadline: string | null = null, prompt = "Start fixture") => {
    const operationId = randomUUID();
    const request = { operationId, runId: operationId, callbacks: randomUUID(), cwd: root, sessionDir: dir, sessionId, lane: "foreground", resources: "configured",
      deadline, model: "fixture", providerOptions: { thinking: "low" }, images: [{ mime: "image/png", base64: "Zml4dHVyZQ==" }], prompt, systemPrompt: "" };
    expect(await app.handle("start", request)).toEqual({ operationId });
    expect(await app.handle("start", request)).toEqual({ operationId });
    await expect(app.handle("start", { ...request, prompt: "different" })).rejects.toThrow("digest changed");
    return operationId;
  };
  const transcript = (runId: string, limit = 1) => app.handle("transcript", { sessionDir, runId, limit }) as Promise<{ text: string; partial?: true }[]>;
  const status = async (operationId: string) => endpoints.status.output.parse(await app.handle("status", { operationId }));
  const settled = (id: string) => observe(() => status(id), state => state.outcome !== null);
  const lastTurn = async () => JSON.parse((await readFile(join(root, "codex-turn-pids"), "utf8")).trim().split("\n").at(-1)!) as { pid: number; guardian: number };
  const first = await start(null);
  expect(await observe(() => transcript(first), items => !!items[0]?.partial)).toMatchObject([{ text: "Started", partial: true }]);
  const firstProcess = await lastTurn();
  expect(await app.handle("inject", { operationId: first, message: "Finished" })).toEqual({ accepted: true });
  expect((await settled(first)).outcome).toEqual({ outcome: "finished", sessionId: threadId, error: null });
  expect(() => process.kill(firstProcess.pid, 0)).toThrow();
  expect(events).toContainEqual(expect.objectContaining({ kind: "settled", operationId: first }));
  const firstSettlement = events.findIndex(event => runtimeEventSchema.parse(event).kind === "settled");
  expect(events.slice(0, firstSettlement)).toContainEqual({ kind: "output", value: { sequence: 1, from: 0, text: "Started\n\n" } });
  expect(await app.handle("release", { operationId: first })).toEqual({ released: true });

  await app.stop();
  app = await open();
  expect(await app.handle("transcript", { sessionDir, limit: 10, page: true })).toMatchObject({ items: [
    { kind: "text", text: "Before steer", messageId: "codex:item" },
    { kind: "user", inputDigest: new Bun.CryptoHasher("sha256").update("Finished").digest("hex") },
    { kind: "text", text: "Updated approach", thinking: true },
    { kind: "text", text: "Finished", messageId: "codex:answer" },
  ], nextCursor: null });
  expect((await status(first)).outcome?.sessionId).toBe(threadId);
  const second = await start(threadId);
  expect(await observe(() => transcript(second), items => !!items[0]?.partial)).toMatchObject([{ text: "Resumed" }]);
  const secondProcess = await lastTurn();
  expect(await app.handle("abort", { operationId: second })).toEqual({ requested: true });
  expect((await settled(second)).outcome).toEqual({ outcome: "failed", sessionId: threadId, error: "Codex turn interrupted", stopEvidence: "turn_cancelled" });
  expect(() => process.kill(secondProcess.pid, 0)).not.toThrow();
  const continued = await start(threadId);
  await observe(() => transcript(continued), items => !!items[0]?.partial);
  expect((await lastTurn()).pid).toBe(secondProcess.pid);
  await app.handle("inject", { operationId: continued, message: "After cancel" });
  expect((await settled(continued)).outcome?.outcome).toBe("finished");

  const other = join(root, "unrelated");
  await mkdir(other);
  expect((await settled(await start(threadId, other))).outcome).toMatchObject({ outcome: "unavailable", sessionId: null });
  const timed = await start(threadId, sessionDir, new Date(Date.now() + 750).toISOString());
  expect((await settled(timed)).outcome).toMatchObject({ outcome: "timed_out" });

  const unknown = await start(threadId, sessionDir, null, "Ignore interrupt");
  await observe(() => transcript(unknown), items => !!items[0]?.partial);
  const lost = await lastTurn();
  process.kill(lost.guardian, "SIGKILL");
  try {
    await expect(app.handle("abort", { operationId: unknown })).rejects.toThrow(/stop (unknown|is unconfirmed)/);
    expect((await status(unknown)).outcome).toBeNull();
  } finally {
    try { process.kill(lost.pid, "SIGKILL"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
  }
  await app.stop();
  app = await open();
  expect((await status(unknown)).outcome).toBeNull();
  await expect(app.handle("release", { operationId: unknown })).rejects.toMatchObject({ code: "conflict" });
  await writeFile(join(root, "native-session-missing"), "");
  expect((await settled(await start(threadId))).outcome).toMatchObject({ outcome: "failed", error: expect.stringContaining("Start a new conversation") });
  if (process.platform === "darwin") expect(await readdir(join(data, "receipts"))).toEqual([]);
}, 20_000);

test.skipIf(process.platform === "win32")("[CODEX-001] [CODEX-007] built module relays approval decisions and input through the Chrona host", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await realpath(await mkdtemp(join(tmpdir(), "chrona-codex-host-")));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, "data"), resources = resolve(import.meta.dir, "../release"), material = join(resources, "codex");
  const helper = await testGuardian(root);
  const command = join(root, "codex");
  await writeFile(command, fixture.replace("existsSync('logged-in')", "true"), { mode: 0o700 });
  await mkdir(dataDir);
  const db = testDb({ injectedAgent: false });
  const database = (await db.$queryRawUnsafe<{ name: string; file: string }[]>("PRAGMA database_list")).find(item => item.name === "main")!.file;
  cleanup.defer(async () => { await db.$disconnect(); await rm(dirname(database), { recursive: true, force: true }); });
  const workspace = await db.workspace.create({ data: { name: "Codex test" } });
  const sdk = resolve(import.meta.dir, "../Chrona/packages/app-sdk");
  const sandbox = createScriptSandbox({ dataDir, moduleSdk: sdk, processHelper: helper });
  const ports: StewardPorts = { db, dataDir, publicUrl: null, now: () => new Date(), moduleExternalResources: resources,
    moduleSdk: sdk, sandbox: { ...sandbox.health, ...sandbox } };
  registerSystemModules();
  registerLocalRuntime();
  const release = await resolveExternalRelease(ports, "codex");
  const platformDir = join(dataDir, "platform");
  await storeVersionMaterial(platformDir, await snapshotModuleMaterial(resources, "codex", { verifyTree: true }));
  await cp(material, join(platformDir, "store", release.hash), { recursive: true });
  const module = await db.module.create({ data: { workspaceId: workspace.id, name: "codex", status: "paused", dataSchema: release.manifest.data.schema } });
  await db.moduleVersion.create({ data: { moduleId: module.id, hash: release.hash, source: "external", manifest: release.manifest, status: "approved", intent: {}, report: {} } });
  const context = moduleContext(ports, workspace.id);
  const modules = { codex: { settings: { command } } };
  const target = await buildGeneration(context, { sources: {
    "chrona.config.ts": "export const systemConfig = " + JSON.stringify({ modules }) + ";",
  } }, { codex: release.hash });
  await activateGeneration(context, target.id);
  const supervisor = moduleSupervisor(ports);
  cleanup.defer(() => supervisor.stop());
  await supervisor.start();
  const catalog = await observe(() => listAgentProviders(ports, workspace.id, { id: "codex" }), result => result.items[0]?.available === true);
  expect(catalog.items[0]).toMatchObject({ id: "codex", moduleId: module.id, available: true });
  expect(supervisor.registration(module.id, release.hash).state).toBe("ready");
  const binding = await selectAgentProvider(ports, workspace.id, "codex");
  expect(await callProviderEndpoint(ports, workspace.id, binding, "inspect", { query: "models", version: 1, args: {} }))
    .toMatchObject({ data: { defaultModel: "fixture" } });

  const token = randomUUID(), deadline = new Date(Date.now() + 10_000), sessionDir = join(root, "sessions");
  const owner = await db.agentContext.create({ data: { workspaceId: workspace.id, ownerId: "owner", moduleId: module.id, hash: release.hash } });
  const run = await db.run.create({ data: { id: randomUUID(), workspaceId: workspace.id, lane: "foreground", trigger: "message",
    status: "running", sessionId: owner.id, provider: "codex", tokenHash: createHash("sha256").update(token).digest("hex"), cwd: root, prompt: "Fixture",
    deadlineAt: deadline, leaseUntil: deadline } });
  await db.agentRunProvider.create({ data: { runId: run.id, providerId: binding.providerId, moduleId: binding.moduleId, hash: binding.hash,
    revision: binding.revision, declaration: binding.declaration as Prisma.InputJsonValue, providerOptions: { thinking: "low" }, kind: "conversation" } });
  const channel = createProviderChannel(ports, run);
  cleanup.defer(() => channel.close());
  const handle = await startLocalProvider(ports, workspace.id, { runId: run.id, token, cwd: root, sessionDir, sessionId: null,
    lane: "foreground", prompt: "Approvals", systemPrompt: "", model: "fixture", resources: "configured", deadline, events: channel.events });
  liveRuns.set(run.id, handle);
  cleanup.defer(() => { liveRuns.delete(run.id); });
  const control = createProviderControl(ports, workspace.id);
  const interactions = async () => (await control.list(undefined, [run.id]))[0]?.interactions ?? [];
  const pending = (title: string) => observe(async () => (await interactions()).find(item => item.status === "pending" && item.question.title === title), Boolean);
  for (const [title, context, value] of [
    ["Codex command approval", "printf approved", 0], ["Codex file change approval", "notes.md", 1],
    ["Codex additional permissions", '"enabled":true', true], ["Choose a color", "Which color?", 0],
    ["Codex command approval", "printf cancelled", null],
  ] as const) {
    const request = (await pending(title))!;
    expect(request.question.message).toContain(context);
    expect(await control.answer(request.id, value === null ? { decision: "cancel" } : { decision: "submit", value })).toEqual({ ok: true });
  }
  const expiring = (await pending("Expiring input"))!;
  await observe(async () => (await interactions()).find(item => item.id === expiring.id)?.status, status => status === "expired");
  await expect(control.answer(expiring.id, { decision: "submit", value: "Late" })).rejects.toMatchObject({ code: "conflict" });
  const withdrawn = (await pending("Codex command approval"))!;
  expect(withdrawn.question.message).toContain("printf withdrawn");
  await handle.inject("Host reply");
  await observe(async () => (await interactions()).find(item => item.id === withdrawn.id)?.status, status => status === "interrupted");
  await expect(control.answer(withdrawn.id, { decision: "submit", value: 0 })).rejects.toMatchObject({ code: "conflict" });
  expect(await handle.done).toMatchObject({ outcome: "finished", sessionId: threadId });
  expect(await callProviderEndpoint(ports, workspace.id, binding, "transcript", { sessionDir, limit: 4, page: true }))
    .toMatchObject({ items: [{ text: "Before steer" }, { kind: "user" }, { thinking: true }, { text: "Host reply" }] });
}, 20_000);
