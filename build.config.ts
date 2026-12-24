export const buildConfig = {
  "steps": [
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "runtime.ts",
      "inputs": [
        "application.ts",
        "bun.lock",
        "package.json",
        "runtime.ts",
        "schema.ts"
      ],
      "outputs": ["index.ts"]
    },
    {
      "type": "bun",
      "target": "linux-x64",
      "toolchain": "1.4.5",
      "entry": "material-test.ts",
      "inputs": [
        "bun.lock",
        "material-test.ts",
        "package.json",
        "schema.ts"
      ],
      "outputs": ["test-entry.ts"]
    }
  ],
  "assets": [
    {
      "path": "native-plugin/.agents/plugins/marketplace.json",
      "sha256": "1237e9d75d6e7b394ab86eb21b24dae7d779aca51d0f081185bef3bb4a1669ef"
    },
    {
      "path": "native-plugin/chrona-turn/.codex-plugin/plugin.json",
      "sha256": "118ec142f65abcd717616f561ecbfb179e0fcfe92a657278556faffa9034956d"
    },
    {
      "path": "native-plugin/chrona-turn/.mcp.json",
      "sha256": "9e341fe524e96a708253d6ee347b382f00a8b9e314562d062f000387bde68243"
    },
    {
      "path": "native-plugin/chrona-turn/bridge.mjs",
      "sha256": "01efc05c2cc88b8f5e6815008eb8299143c6ca361530f5b76684fee97409eae6"
    },
    {
      "path": "native-plugin/chrona-turn/hooks/hooks.json",
      "sha256": "467cb4f119c88a8fd2eb695dd8855bb0932b7e912d64326f2bb3cf4ae27f6b3c"
    },
    {
      "path": "THIRD-PARTY-NOTICES.txt",
      "sha256": "8f7b38011014052e492f8e2040c121e72df58d570f314b6f9674cbc056def906"
    }
  ]
};
