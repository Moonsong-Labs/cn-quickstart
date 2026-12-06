import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    server: { deps: { external: [/\/build\/generated-daml-bindings\//] } },
    projects: [
      { extends: true, test: { name: 'unit', include: ['test/**/*.test.ts'] } },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['integration/*.test.ts'],
          fileParallelism: false,
        },
      },
      // Java migration comparisons need a host JDK, so they stay out of the LocalNet test container.
      {
        extends: true,
        test: {
          name: 'backward-compatibility',
          include: ['integration/backward-compatibility/*.test.ts'],
        },
      },
    ],
  },
});
