export {
  authAccount,
  authChangePassword,
  authCreateUser,
  authListUsers,
  authLogin,
  authLogout,
  authNewRecoveryKey,
  authRecover,
  authResetPassword,
  authSession,
  authSetupOwner,
  authSetActive,
  authStatus,
  AuthFailure,
} from "./auth";
export type { AuthFailureCode, AuthStatus, ListedUser, SignedInUser, WithRecoveryKey } from "./auth";
export { moveDataFolder, restartApp, StorageFailure } from "./storage";
export type { RelocationReport, StorageFailureCode } from "./storage";
export { createBusinessBackup, inspectBusinessBackup, restoreBusinessBackup, BackupFailure } from "./backup";
export type { BackupFailureCode, BackupReport, InspectedBackup, RestoreReport } from "./backup";
export { getAppVersion, invokeCommand, isTauri } from "./tauri";
export { listHistoricalFiles, readHistoricalFile } from "./files";
export { recognizeHistoricalFile } from "./ocr";
export type { HistoricalOcrPage } from "./ocr";
export type { ListedHistoricalFile } from "./files";
export { purgeTrash, tauriPdfRenderer } from "./pdf";
export { hostMessage, onFileDrag, readDroppedImage, saveDesignOnHost } from "./design";
export type { DesignSaveReport, DesignSaveRequest, DroppedImage, FileDragEvent } from "./design";
export type { PdfRenderRequest, PurgeReport, PurgeRequest } from "./pdf";
export { aiCredentialClear, aiCredentialConfigured, aiCredentialSet, aiCredentialStatus, aiFailureOf, completeAi } from "./ai";
export type { AiCompletionRequest, AiCredentialStatus, AiFailure } from "./ai";
export { hostErrorSchema } from "./host-error";
export type { HostError, StartupStage } from "./host-error";
export { appPathsSchema, getStartupStatus, startupErrorFromHost, startupStatusSchema } from "./startup";
export type { AppPaths, StartupStatus } from "./startup";
