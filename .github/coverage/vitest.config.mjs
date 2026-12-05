import { defineConfig } from 'vitest/config';
import base from '../../vite.config.ts';
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [...base.test.include, '.github/coverage/*.test.mjs'],
  },
});
