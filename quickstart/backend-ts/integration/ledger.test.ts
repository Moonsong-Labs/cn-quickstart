import { expect, test } from 'vitest';
import { createApplication } from '../src/bootstrap.ts';

const INTEGRATION_TIMEOUT_MS = 30_000;

test(
  'Initializes the application with its LocalNet service connection',
  async () => {
    const { app, pqs } = await createApplication();
    try {
      const health = await app.handle(new Request('http://localhost/health'));
      expect(health.status).toBe(200);
      expect((await pqs.query('SELECT current_database() AS name')).rows[0].name).toBe(
        process.env.POSTGRES_DATABASE,
      );
    } finally {
      await pqs.end();
    }
  },
  INTEGRATION_TIMEOUT_MS,
);
