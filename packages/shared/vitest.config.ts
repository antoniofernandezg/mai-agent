import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    // vitest 5 no longer excludes dist/ by default; without this, a prior
    // `pnpm build` makes every test run twice (src + compiled copy).
    exclude: [...configDefaults.exclude, "**/dist/**"],
  },
});
