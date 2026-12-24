import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  test: {
    // jsdom by default so component/hook tests can be added without further
    // config; the pure-function and server-side suites opt back out with a
    // `// @vitest-environment node` docblock (next/server needs the real
    // Request/Response globals, which jsdom does not provide).
    environment: 'jsdom',
    // Newer Node versions define their own localStorage global, which hides jsdom's.
    execArgv: ['--no-experimental-webstorage'],
    include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
});
