// eslint.config.mjs
import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  // Build output and Node build scripts are not plugin code.
  globalIgnores(["node_modules", "dist", "main.js", "esbuild.config.mjs"]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.*"],
        },
      },
    },
    rules: {
      // SSE only: requestUrl() buffers the whole response, Server-Sent
      // Events require incremental streaming of resp.body. Keep the other
      // restricted globals by re-declaring the list without `fetch`.
      "no-restricted-globals": [
        "warn",
        {
          name: "ofetch",
          message: "Use the built-in `requestUrl` function instead of `ofetch`.",
        },
      ],
    },
  },
]);
