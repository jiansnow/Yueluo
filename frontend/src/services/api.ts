/** FastAPI HTTP 封装：自动带本地 Bearer token */
import type { AnchorRecord, EnrichResult } from '../types/anchor';
import type { JumpRequest, JumpResult } from '../types/integration';
import type { CaseDetail, CaseSummary, DocumentMeta, ImportResult, PageGeometry } from '../types/case';
import type { CreateCardPayload, MindCardRecord, UpdateCardPayload } from '../types/mindmap';

// Identical PDFs can occur in unrelated cases. Scope document and anchor reads and writes.
let caseScope: string|null = null;
export function scopeRequests(id:string|null) { caseScope=id }
function scoped(path:string) {
  if(!caseScope || !/^\/api\/(documents|anchors|ocr)\//.test(path)) return path;
  return path + (path.includes('?')?'&':'?') + 'workspace_id=' + encodeURIComponent(caseScope);
}
let cached: { baseUrl: string; token: string } | null = null;

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

async function endpoint(): Promise<{ baseUrl: string; token: string }> {
  if (cached) return cached;
  const cfg = await window.yj.config();
  if (!cfg.ok || !cfg.baseUrl || !cfg.token) {
    throw new ApiError(cfg.error ?? '后端未就绪', 0);
  }
  cached = { baseUrl: cfg.baseUrl, token: cfg.token };
  return cached;
}

export function resetEndpoint(): void {
  cached = null;
}

/** 给 <img>/pdfjs 用的地址（带 ?token=，后端只对 page-image / crop 放行） */
export async function assetUrl(path: string, withToken = true): Promise<string> {
  path = scoped(path);
  const { baseUrl, token } = await endpoint();
  if (!withToken) return `${baseUrl}${path}`;
  const sep = path.includes('?') ? '&' : '?';
  return `${baseUrl}${path}${sep}token=${encodeURIComponent(token)}`;
}

/** 同步版：渲染层已经在 bootstrap 时连过后端，这里直接取缓存值拼 URL */
export function syncAssetUrl(path: string): string {
  path = scoped(path);
  if (!cached) return '';
  const sep = path.includes('?') ? '&' : '?';
  return `${cached.baseUrl}${path}${sep}token=${encodeURIComponent(cached.token)}`;
}

export function pageImageUrlSync(md5: string, page: number, scale: number): string {
  return syncAssetUrl(`/api/documents/${md5}/page-image?page=${page}&scale=${scale.toFixed(3)}`);
}

export async function authHeaders(): Promise<Record<string, string>> {
  const { token } = await endpoint();
  return { Authorization: `Bearer ${token}` };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  path = scoped(path);
  const { baseUrl, token } = await endpoint();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const detail = (data as { detail?: { message?: string } | string }).detail;
    const message =
      typeof detail === 'string' ? detail : (detail?.message ?? `请求失败（HTTP ${res.status}）`);
    throw new ApiError(message, res.status);
  }
  return data as T;
}

export interface Capabilities {
  version: string;
  data_root: string;
  ocr: {
    tiers: { tier: number; name: string; ready: boolean }[];
    vision_available: boolean;
    rapidocr_available: boolean;
    platform: string;
    python: string;
    disk_free_gb: number;
  };
  features: Record<string, boolean>;
}

export interface RectPayload {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface CreateAnchorPayload {
  page: number;
  rect: RectPayload;
  subtype?: string;
  color?: string;
  quote_text?: string;
  parent_id?: string | null;
  make_card?: boolean;
  heading_level?: number;
}

export interface NormalizeA4Payload {
  scope: 'all' | 'current' | 'custom';
  pages?: string | null;
  current_page?: number | null;
  force_portrait?: boolean;
}

export interface NormalizeA4Result {
  status: 'normalized' | 'unchanged';
  md5: string;
  old_md5?: string;
  page_count: number;
  pages: number[];
  anchors_updated: number;
  backup_path: string;
  elapsed_ms: number;
  force_portrait: boolean;
  message?: string;
}

// ---- M4：后台任务 / .smap / 全文搜索 ----

export interface JobSnapshot {
  id: string;
  kind: string;
  title: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'cancelled';
  total: number;
  done: number;
  stage: string;
  message: string;
  error: string;
  result: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
  elapsed_ms: number;
}

export interface SmapInfo {
  format: string;
  version: number;
  app: string;
  encrypted: boolean;
  case: { name?: string; created_at?: number };
  stats: { cards?: number; anchors?: number; assets?: number; documents?: number; pages?: number };
  documents: { md5: string; display_name: string; page_count?: number }[];
  options: { include_documents?: boolean; encrypted?: boolean };
  size: number;
}

export interface SearchHit {
  md5: string;
  doc: string | null;
  page: number;
  text: string;
  snippet: string;
  box: number[] | null;
  kind: 'ocr' | 'text';
}

export interface SearchResult {
  query: string;
  total: number;
  hits: SearchHit[];
  indexed_pages: number;
  partial_docs: string[];
  documents: number;
}

export interface OcrDocStatus {
  md5: string;
  doc: string;
  page_count: number;
  indexed: number;
  mode: string | null;
  engine: string | null;
  missing_file: boolean;
  done: boolean;
}

export interface OcrStatus {
  documents: OcrDocStatus[];
  total_pages: number;
  indexed_pages: number;
  complete: boolean;
}

export const api = {
  health: () => request<{ status: string; version: string; pid: number }>('/api/health'),
  capabilities: () => request<Capabilities>('/api/capabilities'),
  listCases: () => request<{ cases: CaseSummary[] }>('/api/cases'),
  createCase: (name: string, directory?: string | null) =>
    request<{ case: CaseSummary }>('/api/cases', {
      method: 'POST',
      body: JSON.stringify({ name, directory: directory ?? null }),
    }),
  openCase: (directory: string) =>
    request<{ case: CaseSummary; swept_documents: number }>('/api/cases/open', {
      method: 'POST',
      body: JSON.stringify({ directory }),
    }),
  caseDetail: (caseId: string) => request<CaseDetail>(`/api/cases/${caseId}`),
  removeCase: (item: CaseSummary, mode: 'record' | 'trash') =>
    request<{ removed: boolean }>('/api/cases/' + encodeURIComponent(item.id), {
      method: 'DELETE', body: JSON.stringify({mode, directory:item.dir}),
    }),
  renameCase: (caseId: string, name: string) =>
    request<{ case: CaseSummary }>(`/api/cases/${caseId}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  reorderDocuments: (caseId:string,previous:string[],order:string[]) =>
    request<{updated_at:number}>('/api/cases/'+encodeURIComponent(caseId)+'/document-order',{
      method:'PUT',body:JSON.stringify({previous,order}),
    }),
  listDocuments: (caseId: string) =>
    request<{ documents: DocumentMeta[] }>(`/api/cases/${caseId}/documents`),
  updateDocument: (caseId: string, md5: string, patch: Partial<DocumentMeta>) =>
    request<{ document: DocumentMeta }>(`/api/cases/${caseId}/documents/${md5}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteDocument: (caseId: string, md5: string) =>
    request<{ status: string }>(`/api/cases/${caseId}/documents/${md5}`, { method: 'DELETE' }),
  /** 上传在 Electron 主进程完成（fs.openAsBlob 流式，不把 500MB 读进渲染进程） */
  importPdfs: (caseId: string, filePaths: string[], password?: string | null) =>
    window.yj.importPdfs({ caseId, filePaths, password: password ?? null }) as Promise<ImportResult[]>,

  // ---- M2：PDF 阅读与摘录 ----
  documentPages: (md5: string) =>
    request<{ md5: string; page_count: number; pages: PageGeometry[] }>(`/api/documents/${md5}/pages`),
  listAnchors: (md5: string) => request<{ anchors: AnchorRecord[] }>(`/api/documents/${md5}/anchors`),
  createAnchor: (md5: string, body: CreateAnchorPayload) =>
    request<{ anchor: AnchorRecord; card: Record<string, unknown> | null }>(
      `/api/documents/${md5}/anchors`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  enrichAnchor: (md5: string, anchorId: string) =>
    request<EnrichResult>(`/api/anchors/${anchorId}/enrich?md5=${encodeURIComponent(md5)}`, {
      method: 'POST',
    }),
  resizeAnchor: (md5:string, id:string, rect:RectPayload, previous:RectPayload) =>
    request<EnrichResult>('/api/anchors/'+encodeURIComponent(id)+'/bounds?md5='+encodeURIComponent(md5), {
      method:'PUT', body:JSON.stringify({rect,previous}),
    }),
  recognizeAnchor: (md5:string,id:string) =>
    request<{text:string;engine:string}>('/api/anchors/'+encodeURIComponent(id)+'/recognize?md5='+encodeURIComponent(md5), {method:'POST'}),
  updateAnchor: (md5: string, anchorId: string, patch: { color?: string; quote_text?: string }) =>
    request<{ anchor: AnchorRecord }>(
      `/api/anchors/${anchorId}?md5=${encodeURIComponent(md5)}`,
      { method: 'PATCH', body: JSON.stringify(patch) },
    ),
  deleteAnchor: (md5: string, anchorId: string) =>
    request<{ status: string }>(`/api/anchors/${anchorId}?md5=${encodeURIComponent(md5)}`, {
      method: 'DELETE',
    }),
  ocrRegion: (md5: string, page: number, rect: RectPayload, cropScale = 2.5) =>
    request<{ text: string; tier: number; engine: string; elapsed_ms: number }>('/api/ocr/region', {
      method: 'POST',
      body: JSON.stringify({ md5, page, rect, crop_scale: cropScale }),
    }),
  normalizeA4: (md5: string, body: NormalizeA4Payload) =>
    request<NormalizeA4Result>(`/api/documents/${md5}/normalize-a4`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  pageImageUrl: (md5: string, page: number, scale: number) =>
    assetUrl(`/api/documents/${md5}/page-image?page=${page}&scale=${scale.toFixed(3)}`),

  // ---- M3：思维导图卡片树 ----
  setMapLevel: (caseId:string,level:number) =>
    request<{expanded:Record<string,number>}>('/api/cases/'+encodeURIComponent(caseId)+'/map-level', {
      method:'PUT',body:JSON.stringify({level}),
    }),
  history: (caseId:string, direction:'undo'|'redo') =>
    request<{focus:string|null;label:string;documents:boolean}>(`/api/cases/${caseId}/history/${direction}`,{method:'POST'}),
  listCards: (caseId: string) =>
    request<{ cards: MindCardRecord[]; root_id: string; undoDepth:number; redoDepth:number; undoLabel:string; redoLabel:string }>(`/api/cases/${caseId}/cards`),
  createCard: (caseId: string, body: CreateCardPayload) =>
    request<{ card: MindCardRecord }>(`/api/cases/${caseId}/cards`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateCard: (caseId: string, cardId: string, patch: UpdateCardPayload) =>
    request<{ card: MindCardRecord }>(`/api/cases/${caseId}/cards/${cardId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  moveCard: (
    caseId: string,
    cardId: string,
    body: { parent_id: string | null; position?: [number,number]; before_id?: string | null; after_id?: string | null; sort_index?: number | null },
  ) =>
    request<{ card: MindCardRecord }>(`/api/cases/${caseId}/cards/${cardId}/move`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteCard: (caseId: string, cardId: string) =>
    request<{ deleted_cards: string[]; orphan_anchors: string[]; removed_files: string[] }>(
      `/api/cases/${caseId}/cards/${cardId}`,
      { method: 'DELETE' },
    ),
  pageImageUrlSync,
  anchorCropUrl: (md5: string, anchorId: string) => assetUrl(`/api/anchors/${anchorId}/crop?md5=${md5}`),
  anchorCropUrlSync: (md5: string, anchorId: string) =>
    syncAssetUrl(`/api/anchors/${anchorId}/crop?md5=${md5}`),
  pdfFileUrl: (md5: string) => assetUrl(`/api/documents/${md5}/file`, false),

  // ---- M4：.smap 交换包 / 后台任务 / 全文搜索 ----
  smapExport: (caseId: string, body: { out_path?: string | null; include_documents: boolean; password?: string | null }) =>
    request<JobSnapshot>(`/api/cases/${caseId}/export`, { method: 'POST', body: JSON.stringify(body) }),
  smapInspect: (path: string) =>
    request<SmapInfo>('/api/smap/inspect', { method: 'POST', body: JSON.stringify({ path }) }),
  smapImport: (path: string, password?: string | null) =>
    request<JobSnapshot>('/api/smap/import', {
      method: 'POST',
      body: JSON.stringify({ path, password: password ?? null }),
    }),
  job: (jobId: string) => request<JobSnapshot>(`/api/jobs/${jobId}`),
  listJobs: () => request<{ jobs: JobSnapshot[] }>('/api/jobs'),
  cancelJob: (jobId: string) => request<{ status: string }>(`/api/jobs/${jobId}/cancel`, { method: 'POST' }),
  ocrQueue: (caseId: string, docs?: string[] | null) =>
    request<JobSnapshot>(`/api/cases/${caseId}/ocr/queue`, {
      method: 'POST',
      body: JSON.stringify({ docs: docs ?? null }),
    }),
  ocrStatus: (caseId: string) => request<OcrStatus>(`/api/cases/${caseId}/ocr/status`),
  searchCase: (caseId: string, q: string, limit = 300) =>
    request<SearchResult>(`/api/cases/${caseId}/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  // ---- M5：外部整合（外部工具 / 深链 / 脚本）----
  /** 四级降级定位：anchor → rect → quote → page */
  jump: (body: JumpRequest) => request<JumpResult>('/api/v1/jump', { method: 'POST', body: JSON.stringify(body) }),
  /** 直接执行一条 yueluo:// 深链 */
  jumpDeeplink: (url: string) =>
    request<JumpResult>('/api/v1/deeplink', { method: 'POST', body: JSON.stringify({ url }) }),
  /** 把「当前打开的项目/文档/页」报给后端，外部工具可经 /api/v1/health 读到 */
  reportSession: (session: { case_id: string | null; doc_md5: string | null; page: number | null }) =>
    request<{ ok: boolean }>('/api/v1/session', { method: 'POST', body: JSON.stringify(session) }),
};
