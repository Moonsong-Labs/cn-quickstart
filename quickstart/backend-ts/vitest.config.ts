import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Node loads the generated bindings. Inlined by Vitest in the Linux test container, they
    // register every template twice.
    server: { deps: { external: [/\/build\/generated-daml-bindings\//] } },
    projects: [
      { extends: true, test: { name: 'unit', include: ['test/**/*.test.ts'], restoreMocks: true } },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['integration/*.test.ts'],
          fileParallelism: false,
        },
      },
    ],
  },
});
