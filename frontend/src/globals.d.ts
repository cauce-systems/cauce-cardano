/// <reference types="vite/client" />

declare const __ROOT_ENV__: {
  CARDANO_NETWORK?: string;
  INDEXER_URL?: string;
  GATEWAY_URL?: string;
  STORES_URL?: string;
  RELAYER_URL?: string;
  NETWORK_URL?: string;
};

// The validator titles in ../blueprint/plutus.json, or null without one.
declare const __BLUEPRINT_TITLES__: string[] | null;

interface ImportMetaEnv {
  readonly VITE_BLOCKFROST_PROJECT_ID?: string;
  readonly VITE_POINTS_POLICY?: string;
}
