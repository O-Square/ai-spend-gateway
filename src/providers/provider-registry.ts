import type { ChatProvider } from './provider.js';

/** The providers this gateway can reach, by name. */
export class ProviderRegistry {
  private readonly providers = new Map<string, ChatProvider>();

  constructor(providers: ChatProvider[] = []) {
    for (const provider of providers) this.register(provider);
  }

  register(provider: ChatProvider): void {
    this.providers.set(provider.name, provider);
  }

  get(name: string): ChatProvider | undefined {
    return this.providers.get(name);
  }

  has(name: string): boolean {
    return this.providers.has(name);
  }

  names(): string[] {
    return [...this.providers.keys()];
  }
}
