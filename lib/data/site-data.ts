// The site's single data module. Every page and component imports its data reads and view
// types from here; there is no second data source and no build-time switch. The implementations
// below are the onchain adapter (RPC + per-chain subgraphs); types are the neutral domain leaves.
export * from './types';
export * from './view-models';
export * from './domain';
export * from './onchain-source';
export * from './metrics-repository';
