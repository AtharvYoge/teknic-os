import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const NODE_BUILTINS = { group: ["node:*"], message: "Node built-ins are only allowed in tests and test drivers." };
const TAURI = {
  group: ["@tauri-apps/api/*", "@tauri-apps/plugin-*"],
  message: "Use src/core/platform instead of calling Tauri directly.",
};
// Repositories and domain code run inside transactions: no IPC, files, AI or UI from there (B4).
const SLOW_OR_UI_FROM_DATA = {
  group: ["@/core/platform", "@/core/platform/*", "@/app/*", "react", "react-*"],
  message: "Data and domain code must not do platform I/O or UI work; prepare inputs in the service, outside the transaction.",
};

const DIRECT_FORMATTING = [
  {
    selector: "NewExpression[callee.object.name='Intl'][callee.property.name=/^(NumberFormat|DateTimeFormat)$/]",
    message: "Format numbers and dates through src/core/format (Western digits, Indian grouping, business time zone).",
  },
  {
    selector: "CallExpression[callee.property.name=/^toLocale(String|DateString|TimeString)$/]",
    message: "Format numbers and dates through src/core/format (Western digits, Indian grouping, business time zone).",
  },
];

export default tseslint.config(
  { ignores: ["dist", "src-tauri", "node_modules", "coverage"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.strictTypeChecked],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      "no-restricted-imports": ["error", { patterns: [NODE_BUILTINS, TAURI] }],
      "no-restricted-syntax": ["error", ...DIRECT_FORMATTING],
    },
  },
  {
    files: ["src/modules/*/data/**", "src/modules/*/domain/**"],
    rules: { "no-restricted-imports": ["error", { patterns: [NODE_BUILTINS, TAURI, SLOW_OR_UI_FROM_DATA] }] },
  },
  {
    files: ["src/core/platform/**", "src/core/database/tauri-driver.ts", "src/core/logging/**"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    files: ["src/core/format/**"],
    rules: { "no-restricted-syntax": "off" },
  },
  {
    files: ["scripts/**/*.mjs"],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 2023, globals: globals.node },
  },
  {
    files: ["**/*.test.{ts,tsx}", "src/test/**", "src/core/database/node-driver.ts", "vite.config.ts"],
    languageOptions: { globals: globals.node },
    rules: { "no-restricted-imports": "off" },
  },
);
