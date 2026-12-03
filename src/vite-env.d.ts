/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/react" />

interface ImportMetaEnv {
  readonly VITE_ALLOW_BROWSER?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
