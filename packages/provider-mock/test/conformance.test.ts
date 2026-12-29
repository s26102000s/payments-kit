import { describe, expect, it } from 'vitest';
import { runProviderConformance } from '@payments-kit/core/testing';
import { mockProvider } from '../src/index';

runProviderConformance({
  create: () => mockProvider(),
  invalidWebhook: { rawBody: '{}', headers: { 'x-mock-signature': 'bad' } },
  test: { describe, it, expect },
});
