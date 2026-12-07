// Exposes the shell's ReactLynx runtime to mini-app bundles loaded at runtime.
import '@lynx-js/react/experimental/lazy/import';

// React bindings
export {
  SuperAppProvider,
  buildRegistryUrl,
  useSuperApp,
} from './SuperApp.js';
export type {
  ActiveRoute,
  MiniAppUi,
  SuperApp,
  SuperAppProviderProps,
  Toast,
} from './SuperApp.js';
export { MiniAppView } from './MiniAppView.js';
export type { MiniAppViewProps } from './MiniAppView.js';

// Extension points: abstractions a shell can implement, and the defaults
export type {
  Caller,
  HostDecoratorFactory,
  SqlEngine,
  StorageAdapter,
} from './core/services.js';
export { MemoryStorage } from './core/storage.js';
export { HostDecorator } from './decorators/HostDecorator.js';
export { traceHostCalls } from './decorators/TracingHost.js';
export type { HostCall, HostTracer } from './decorators/TracingHost.js';
export {
  HttpRegistryClient,
  StaticRegistryClient,
} from './registry/RegistryClient.js';
export type { RegistryClient } from './registry/RegistryClient.js';
export { LazyBundleLoader } from './loader/BundleLoader.js';
export type { BundleLoader, MiniAppComponent } from './loader/BundleLoader.js';
