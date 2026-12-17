/** 思维导图节点与挂靠目标类型（M3 使用，先定型避免后续改协议） */

export interface CardAnchorInfo {
  md5: string;
  page: number;
  quote: string;
  crop: string | null;
  color: string | null;
}

export interface MindCard {
  id: string;
  case_id: string;
  parent_id: string | null;
  sort_index: number;
  heading_level: number;
  content: string;
  summary: string;
  color: string;
  tags: string[];
  anchor_id: string | null;
  /** 后端 join 出来的锚点摘要（缩略图、页码、原文） */
  anchor?: CardAnchorInfo | null;
  is_expanded: number;
  float_origin?: string | null;
  custom_dx: number;
  custom_dy: number;
  created_at: number;
  updated_at: number;
}

export interface MindNodeLayout {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
}

/** 右侧框选时的挂靠目标：新卡片默认落在 targetParentId 的下一级末尾 */
export interface MountTarget {
  targetParentId: string | null;
  /** 一闪而过的蓝色靶心角标（定位提示用） */
  pulseAt: number;
}

export const COLOR_UNFAVORABLE = '#C83E37';
export const COLOR_FAVORABLE = '#2B6CB0';
export const COLOR_NEUTRAL = '#8A949E';

/** 接口层原样返回的卡片行（后端 snake_case + join 出来的 anchor） */
export type MindCardRecord = MindCard;

export interface CreateCardPayload {
  parent_id?: string | null;
  content?: string;
  color?: string;
  heading_level?: number;
  anchor_id?: string | null;
  id?: string;
  sort_index?: number;
  tags?: string[];
  is_expanded?: number;
}

export interface UpdateCardPayload {
  content?: string;
  summary?: string;
  color?: string;
  is_expanded?: number;
  heading_level?: number;
  tags?: string[];
}
