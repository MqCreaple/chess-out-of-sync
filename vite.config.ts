import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

/** Vite builds the browser client; Vitest runs the unit tests in tests/. */
export default defineConfig({
  root: 'src/client',
  plugins: [{
    name: 'rules-route',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url;
        if (url && (url === '/rules' || url.startsWith('/rules?'))) req.url = url.replace('/rules', '/rules.html');
        next();
      });
    },
  }],
  build: {
    outDir: '../../dist/client',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(process.cwd(), 'src/client/index.html'),
        rules: resolve(process.cwd(), 'src/client/rules.html'),
      },
    },
  },
  server: {
    host: true,
    // During `npm run dev:client`, forward the WebSocket to the game server.
    proxy: { '/ws': { target: 'ws://localhost:8080', ws: true } },
  },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
});
