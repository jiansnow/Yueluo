/** 外部整合类型（M5）：与后端 `services/bridge_service.py` 的 EvidenceAnchor / JumpResult 对齐 */

export interface EvidenceAnchor {
  anchor_id: string;
  case_id: string;
  doc_md5: string;
  logical_vol?: string | null;
  page: number;
  rect: [number, number, number, number];
  quote: string;
  color?: string | null;
  crop_image?: string | null;
  external_chunk_id?: string | null;
  external_line_ids?: number[] | string | null;
  external_source_ref?: string | null;
  created_at?: number | null;
}

export interface JumpResult {
  ok: boolean;
  /** 1=anchor_id 2=rect 3=quote 反查 4=仅页  */
  level: 1 | 2 | 3 | 4;
  mode: 'anchor' | 'rect' | 'text' | 'ocr' | 'page' | string;
  case_id: string;
  case_name?: string | null;
  doc_md5: string;
  doc_name?: string | null;
  page: number;
  page_count: number;
  page_size: [number, number];
  rect: [number, number, number, number] | null;
  quote: string;
  anchor_id?: string | null;
  external_chunk_id?: string | null;
  external_source_ref?: string | null;
  deeplink?: string;
  requested_at: number;
  focus_window?: boolean;
}

export interface JumpRequest {
  case_id?: string | null;
  doc_md5?: string | null;
  page?: number | null;
  rect?: number[] | null;
  quote?: string | null;
  anchor_id?: string | null;
  focus_window?: boolean;
}
