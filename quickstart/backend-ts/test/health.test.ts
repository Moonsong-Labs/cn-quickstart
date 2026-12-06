import { expect, test } from 'vitest';
import { createApp } from '../src/app.ts';
import { appDependencies } from './fixtures/dependencies.ts';

test('GET /health returns OK as JSON', async () => {
  const app = createApp(appDependencies);
  const response = await app.handle(new Request('http://localhost/health'));

  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('application/json');
  expect(await response.json()).toEqual({ status: 'ok' });
});
