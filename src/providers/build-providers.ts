import type { Env } from '../config/env.js';
import { FakeProvider } from './fake.provider.js';
import type { ChatProvider } from './provider.js';

/**
 * One provider per configured key. The two fakes are always there: they cost
 * nothing, and a model only reaches them if the config lists it.
 */
export function buildProviders(env: Env): ChatProvider[] {
  void env;
  return [
    new FakeProvider('fake', { chunkDelayMs: 20 }),
    new FakeProvider('fake-backup', { chunkDelayMs: 20 }),
  ];
}
