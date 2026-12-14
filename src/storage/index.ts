export { DexieAdapter } from './dexie-adapter';
export { EncryptedRepo } from './encrypted-repo';
export { IntegrityError, VaultChangedError, VaultExistsError } from './errors';
export { isUuid, newId } from './ids';
export { MemoryAdapter } from './memory-adapter';
export { sameMeta } from './meta-equal';
export type {
  EncryptedRecord,
  FaceIdMeta,
  StorageAdapter,
  VaultKdf,
  VaultMeta,
  VaultMetaV1,
  VaultMetaV2,
  WriteOp,
} from './types';
