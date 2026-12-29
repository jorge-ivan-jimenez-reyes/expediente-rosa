import { defineConfig } from 'vitest/config';

// `pnpm e2e`: levanta su propio valkey-server y la API como proceso. No corre con `pnpm test`.
export default defineConfig({ test: { include: ['e2e/**/*.e2e.ts'], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false } });
