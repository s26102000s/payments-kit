import { describe, expect, it } from 'vitest';
import { createMemoryStore } from '../src/store';
import { runStoreConformance } from '../src/testing';

describe('memory store', () => {
  runStoreConformance({ create: () => createMemoryStore(), test: { describe, it, expect } });
});
