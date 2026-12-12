import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/graphify-out/**"],
  },
  {
    // The helper scripts run in Node, not in a browser: `process` and
    // `console` are globals there.
    files: ["scripts/**/*.mjs", "databricks/**/*.mjs"],
    languageOptions: { globals: globals.node },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // Route handlers and Prisma query builders intentionally use `any`;
      // Zod validates everything that crosses a trust boundary at runtime.
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
);
