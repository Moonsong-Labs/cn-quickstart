// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type ConfigEnv, defineConfig, loadEnv, type Plugin } from 'vite';

function printWelcomeMessage(): Plugin {
  return {
    name: 'print-welcome-message',
    configureServer(server) {
      const print = () =>
        server.config.logger.info(
          `  \x1b[97mVisit \x1b[96mhttp://app-provider.localhost\x1b[1;96m:${server.config.server.port}\x1b[0m\x1b[97m to start\x1b[0m`,
        );
      const http = server.httpServer;
      const handle = http ? Reflect.get(http, '_handle') : undefined;
      if (http && (http.listening || handle)) {
        print();
      } else if (http) {
        http.once('listening', print);
      } else {
        // fallback for older vite/node combos
        setTimeout(print, 100);
      }
    },
  };
}

export default defineConfig(({ mode }: ConfigEnv) => {
  const env = loadEnv(mode, '../');
  const backendPort = env.VITE_BACKEND_PORT || 8080;
  return {
    plugins: [react(), tailwindcss(), printWelcomeMessage()],
    build: {
      // The dApp SDK copies its wallet picker class into a popup as source text. An older target
      // moves class fields into a helper outside the class, which the popup does not have.
      target: 'es2022',
    },
    server: {
      host: 'localhost',
      strictPort: true,
      allowedHosts: ['app-provider.localhost'],
      proxy: {
        '/api': {
          target: `http://localhost:${backendPort}/`,
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
      },
    },
  };
});
