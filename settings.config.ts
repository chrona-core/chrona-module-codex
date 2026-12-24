export const settingsConfig = {
  command: { type: "string", scope: "module", default: "", apply: "restart", description: "codex 可执行文件的绝对路径，留空时使用 PATH" },
} as const;
