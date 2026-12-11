import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/graphify-out/**"],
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
