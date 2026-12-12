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
export { MAX_EMBED_DEPTH, MiniAppView } from './MiniAppView.js';
export type { MiniAppViewProps } from './MiniAppView.js';

// Extension points: abstractions a shell can implement, and the defaults
export type {
  BackButton,
  BundlePreloader,
  Caller,
  DataCipher,
  HostDecoratorFactory,
  NetworkStatus,
  SqlEngine,
  StorageAdapter,
} from './core/services.js';
export { MemoryStorage } from './core/storage.js';
export { EncryptedStorage } from './core/EncryptedStorage.js';
export type { EncryptedStorageOptions, UnreadablePolicy } from './core/EncryptedStorage.js';
export { HostDecorator } from './decorators/HostDecorator.js';
export { traceHostCalls } from './decorators/TracingHost.js';
export type { HostCall, HostTracer } from './decorators/TracingHost.js';
export {
  HttpRegistryClient,
  StaticRegistryClient,
} from './registry/RegistryClient.js';
export type {
  HttpRegistryClientOptions,
  RegistryClient,
  RegistryLoad,
} from './registry/RegistryClient.js';
export {
  INTEGRITY,
  MINIAPP_ID,
  RegistryError,
  checkBundleUrl,
  registryErrorCode,
  urlOrigin,
  validateManifest,
  validateRegistry,
} from './registry/validate.js';
export type { BundleUrlPolicy, RegistryErrorCode } from './registry/validate.js';
export { CachedRegistryClient } from './registry/CachedRegistryClient.js';
export { SignedRegistryClient } from './registry/SignedRegistryClient.js';
export type {
  SignatureVerifier,
  SignedRegistryClientOptions,
  SignedRegistryEnvelope,
  SignedRegistryPayload,
} from './registry/SignedRegistryClient.js';
export type { CachedRegistryClientOptions } from './registry/CachedRegistryClient.js';
export { RegistrySync } from './core/RegistrySync.js';
export type { RegistryState, RegistrySyncOptions } from './core/RegistrySync.js';
export { EventBus } from './core/EventBus.js';
export { StateStore } from './core/StateStore.js';
export type { ListenerErrorReporter } from './core/Listeners.js';
export { Preloading } from './core/Preloading.js';
export type { PreloadChoice, PreloadErrorReporter } from './core/Preloading.js';
export { LazyBundleLoader, bundleUrl } from './loader/BundleLoader.js';

// Working offline: adapters for native modules the host app may provide
export {
  NativeBackButton,
  NativeBundlePreloader,
  NativeCipher,
  NativeNetworkStatus,
  NativeSignatureVerifier,
  NativeStorage,
} from './native.js';
export type {
  NativeBackButtonOptions,
  NativeCipherOptions,
  NativeNetworkStatusOptions,
  NativeStorageOptions,
} from './native.js';
export type { BundleLoader, MiniAppComponent } from './loader/BundleLoader.js';
