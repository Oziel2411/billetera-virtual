import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 20_000,
    // .claude/: las carpetas de trabajo de otras sesiones, con sus propias copias de los tests.
    exclude: [...configDefaults.exclude, '.claude/**'],
  },
});
