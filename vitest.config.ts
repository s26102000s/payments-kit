import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (p: string) => fileURLToPath(new URL(`./packages/${p}`, import.meta.url));

// Tests run against package sources, so no build is needed first.
export default defineConfig({
  resolve: {
    alias: [
      { find: '@payments-kit/core/testing', replacement: src('core/src/testing.ts') },
      { find: '@payments-kit/core', replacement: src('core/src/index.ts') },
      { find: '@payments-kit/provider-mock', replacement: src('provider-mock/src/index.ts') },
      { find: '@payments-kit/provider-stripe', replacement: src('provider-stripe/src/index.ts') },
      { find: '@payments-kit/provider-razorpay', replacement: src('provider-razorpay/src/index.ts') },
      { find: '@payments-kit/store-sql', replacement: src('store-sql/src/index.ts') },
      { find: '@payments-kit/server', replacement: src('server/src/index.ts') },
      { find: '@payments-kit/client', replacement: src('client/src/index.ts') },
      { find: '@payments-kit/react', replacement: src('react/src/index.tsx') },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.{ts,tsx}'], // React tests opt in to jsdom with a `@vitest-environment` comment
    environment: 'node',
  },
});
