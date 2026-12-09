import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // The SDK ships ESM that vitest has to transform to load in the node environment.
    server: { deps: { inline: ['@assembly-js/node-sdk'] } },
  },
});
