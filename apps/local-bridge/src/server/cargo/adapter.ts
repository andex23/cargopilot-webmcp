import type {
  ApplyPageInput,
  AssetResult,
  CanvasInteractionInput,
  CanvasInteractionResult,
  CargoEditorContext,
  CargoScreenContext,
  CargoSite,
  MutationResult,
  PageSnapshot,
  PreviewInput,
  PreviewResult,
  PublishResult,
  SessionStatus,
  SetCodeInput,
  SiteSnapshot,
  UploadAssetsInput,
  WorkspaceSnapshot,
} from "../../shared/types.js";

export interface CargoAdapter {
  getSessionStatus(signal?: AbortSignal): Promise<SessionStatus>;
  openSession(destination?: "workspace" | "selected_site"): Promise<SessionStatus>;
  getWorkspace(refresh?: boolean, signal?: AbortSignal): Promise<WorkspaceSnapshot>;
  listSites(signal?: AbortSignal): Promise<CargoSite[]>;
  selectSite(siteId: string, signal?: AbortSignal): Promise<SiteSnapshot>;
  getPage(pageId: string, signal?: AbortSignal): Promise<PageSnapshot>;
  applyPage(input: ApplyPageInput, signal?: AbortSignal): Promise<MutationResult>;
  uploadAssets(input: UploadAssetsInput, signal?: AbortSignal): Promise<AssetResult>;
  setCode(input: SetCodeInput, signal?: AbortSignal): Promise<MutationResult>;
  preview(input: PreviewInput, signal?: AbortSignal): Promise<PreviewResult>;
  getEditorContext(signal?: AbortSignal): Promise<CargoEditorContext>;
  getScreenContext(signal?: AbortSignal): Promise<CargoScreenContext>;
  interactCanvas(input: CanvasInteractionInput, signal?: AbortSignal): Promise<CanvasInteractionResult>;
  publish(expectedStateVersion: string, signal?: AbortSignal): Promise<PublishResult>;
  close(): Promise<void>;
}
