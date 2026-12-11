/// <reference types="vite/client" />

declare const __ROOT_ENV__: {
  CARDANO_NETWORK?: string;
  INDEXER_URL?: string;
};

interface ImportMetaEnv {
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_POINTS_POLICY?: string;
}
