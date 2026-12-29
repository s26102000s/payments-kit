import { fileURLToPath } from 'node:url';

/** @type {import('next').NextConfig} */
export default {
  // This example lives in a pnpm workspace; point file tracing at the repository root.
  outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
  turbopack: { root: fileURLToPath(new URL('../..', import.meta.url)) },
};
