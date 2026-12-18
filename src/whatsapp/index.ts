import type { AppConfig } from '../config.js';
import { LinkedDeviceProvider } from './linked.js';
import { MetaCloudProvider } from './metaCloud.js';
import type { WhatsAppProvider } from './provider.js';
import { SimulatorProvider } from './simulator.js';

export function createProvider(config: AppConfig): WhatsAppProvider {
  switch (config.WHATSAPP_PROVIDER) {
    case 'simulator':
      return new SimulatorProvider();
    case 'meta':
      return new MetaCloudProvider(config);
    case 'linked':
      return new LinkedDeviceProvider(config.WA_AUTH_DIR);
  }
}

export type { WhatsAppProvider } from './provider.js';
export * from './types.js';
