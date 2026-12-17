/** EvidenceAnchor 统一锚点协议（与未来 外部工具 对齐，M2 起写入） */

export interface EvidenceAnchor {
  anchor_id: string;
  case_id: string;
  doc_md5: string;
  logical_vol?: string | null;
  page: number;
  /** PDF 坐标系（原点左下，单位 pt） */
  rect: [number, number, number, number];
  quote: string;
  external_chunk_id?: string | null;
  external_line_ids?: number[] | null;
  external_source_ref?: string | null;
}

export const ANCHOR_COLORS = {
  unfavorable: '#C83E37',
  favorable: '#2B6CB0',
  green: '#219A60',
  yellow: '#E6B415',
  neutral: '#8A949E',
} as const;

// Preserve aliases for older projects. Only write a new value on an explicit recolor.
export const MARKS = [
  {value:ANCHOR_COLORS.unfavorable, label:'疑问', aliases:['#F03E3E','#C83E37']},
  {value:ANCHOR_COLORS.favorable, label:'重点', aliases:['#20A0FF','#2B6CB0']},
  {value:ANCHOR_COLORS.green, label:'绿色', aliases:[]},
  {value:ANCHOR_COLORS.yellow, label:'黄色', aliases:[]},
  {value:ANCHOR_COLORS.neutral, label:'普通', aliases:['#8C96A0','#8A949E','#EEEEEE']},
];
const byColor = new Map(MARKS.flatMap(mark =>
  [mark.value, ...mark.aliases].map(value => [value, mark] as const)
));
export function findMark(color?:string|null){
  return byColor.get(color?.toUpperCase() ?? '');
}


/** 后端返回的锚点记录（内容空间坐标，原点左下，单位 pt） */
export interface AnchorRecord {
  id: string;
  doc_md5: string;
  page: number;
  rect_x1: number;
  rect_y1: number;
  rect_x2: number;
  rect_y2: number;
  subtype: string;
  color: string;
  quote_text: string;
  crop_image: string | null;
  card_id?: string | null;
  card_content?: string | null;
  created_at: number;
  updated_at: number;
}

export interface EnrichResult {
  anchor: AnchorRecord;
  card: { id: string; content: string; color: string; parent_id: string | null } | null;
  text: string;
  tier: number;
  engine: string;
  elapsed_ms: number;
  crop_ok: boolean;
  image_size: [number, number] | null;
}
