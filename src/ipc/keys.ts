// Typed wrappers for the Keys page commands in src-tauri/src/keys.rs. No command returns a saved key.
import { invoke } from "@tauri-apps/api/core";

export type ServiceKey = { connected: boolean; has_backup: boolean; checked_at: number | null; team: string | null; auto_store: string | null };
export type KeysStatus = { vercel: ServiceKey; linkedin: ServiceKey };
export type BackupService = "provider" | "vercel" | "linkedin" | "blob";

export const keysApi = {
  providerModels: (id: string) => invoke<string[]>("provider_models", { id }),
  /** Opens a page in the user's browser. Rust refuses anything that is not on its list of sites. */
  openHelp: (url: string) => invoke<void>("open_help_link", { url }),
  status: () => invoke<KeysStatus>("keys_status"),
  gmailAddress: () => invoke<string | null>("gmail_status"),
  gmailSave: (address: string, password: string) => invoke<void>("gmail_save", { address, password }),
  gmailRemove: () => invoke<void>("gmail_remove"),
  blobStatus: (ventureId: string) => invoke<ServiceKey>("blob_key_status", { ventureId }),
  blobSave: (ventureId: string, token: string) => invoke<string>("blob_token_save", { ventureId, token }),
  blobDelete: (ventureId: string) => invoke<void>("blob_token_delete", { ventureId }),
  backupSave: (service: BackupService, id: string, token: string) => invoke<string>("key_backup_save", { service, id, token }),
  backupRemove: (service: BackupService, id: string) => invoke<void>("key_backup_remove", { service, id }),
};
