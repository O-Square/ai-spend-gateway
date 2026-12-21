import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Entry points: exercised by the Docker smoke test, not by Vitest.
      exclude: [
        'src/main.ts',
        'src/migrate.ts',
        'src/cli/**',
        'src/**/*.spec.ts',
        'src/**/testing.ts',
      ],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['src/**/*.spec.ts'],
        },
      },
      {
        // The whole app over HTTP, with the fake provider and an in-process
        // Postgres (PGlite). No Docker and no provider keys needed.
        extends: true,
        test: {
          name: 'integration',
          include: ['test/**/*.int-spec.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
