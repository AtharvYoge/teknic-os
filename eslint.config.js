import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "src-tauri", "node_modules", "coverage"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.strict],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["node:*"], message: "Node built-ins are only allowed in tests and test drivers." },
            {
              group: ["@tauri-apps/api/*", "@tauri-apps/plugin-*"],
              message: "Use src/core/platform instead of calling Tauri directly.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/core/platform/**", "src/core/database/tauri-driver.ts", "src/core/logging/**"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["**/*.test.{ts,tsx}", "src/test/**", "src/core/database/node-driver.ts", "vite.config.ts"],
    languageOptions: { globals: globals.node },
    rules: { "no-restricted-imports": "off" },
  },
);
