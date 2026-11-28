import { defineConfig } from 'vitest/config';

/** Vite builds the browser client; Vitest runs the unit tests in tests/. */
export default defineConfig({
  root: 'src/client',
  build: { outDir: '../../dist/client', emptyOutDir: true },
  server: {
    host: true,
    // During `npm run dev:client`, forward the WebSocket to the game server.
    proxy: { '/ws': { target: 'ws://localhost:8080', ws: true } },
  },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
});
