import { expect, test } from "bun:test";
import { endpoints, registration } from "./schema";

test("[CODEX-001] Codex declares one local conversation provider and its endpoints", () => {
  expect(registration.id).toBe("codex");
  expect(registration.capabilities).toMatchObject({ conversation: true, resume: true, liveTranscript: true, interactions: true });
  expect(Object.values(registration.endpoints).every(name => Object.hasOwn(endpoints, name))).toBe(true);
});
