/** 项目、文档、文档元数据类型 */

export interface CaseSummary {
  id: string;
  name: string;
  dir: string;
  created_at: number;
  updated_at: number;
  doc_count: number;
  page_total: number;
}

export type OcrStatus = 'none' | 'running' | 'partial' | 'done';

export interface DocumentMeta {
  md5: string;
  case_id: string;
  logical_vol: string | null;
  display_name: string;
  file_path: string;
  page_count: number;
  has_text_layer: number;
  ocr_status: OcrStatus;
  sort_order: number;
  page_offset: number;
  has_password?: number;
}

export interface CaseDetail {
  case: CaseSummary;
  documents: DocumentMeta[];
  stats: { doc_count: number; page_total: number; text_layer_docs: number };
}

export interface PageGeometry {
  page: number;
  /** 显示尺寸（已套用 /Rotate），单位 pt */
  width: number;
  height: number;
  raw_width: number;
  raw_height: number;
  rotation: number;
}

export type ImportStatus =
  | 'imported'
  | 'duplicate'
  | 'needs_password'
  | 'bad_password'
  | 'error';

export interface ImportResult {
  file_name: string;
  source_path: string;
  status: ImportStatus;
  md5?: string;
  display_name?: string;
  page_count?: number;
  has_text_layer?: number;
  encrypted?: boolean;
  size?: number;
  message?: string;
}
