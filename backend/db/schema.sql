-- 阅络 · 结构化阅读（Yueluo）主库结构
-- SQLite WAL 模式：毫秒级增量读写，读写并发不打架
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;

-- 1. 项目元信息
CREATE TABLE IF NOT EXISTS cases (
    id TEXT PRIMARY KEY,                -- UUID
    name TEXT NOT NULL,
    external_case_id TEXT,              -- 预留：对接 外部工具 项目 ID
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

-- 2. 文档文档表
CREATE TABLE IF NOT EXISTS documents (
    md5 TEXT PRIMARY KEY,               -- 文件 MD5 指纹（与 外部工具 通用）
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    logical_vol TEXT,                   -- 预留：与 外部工具 volume_map.logical_vol 对齐
    display_name TEXT NOT NULL,
    file_path TEXT NOT NULL,            -- 本地绝对路径
    page_count INTEGER NOT NULL,
    has_text_layer INTEGER DEFAULT 0,   -- 0=扫描件 1=原生文字层
    ocr_status TEXT DEFAULT 'none',     -- none | running | partial | done
    passwd TEXT,                        -- 文档打开密码（仅本地，严禁入日志）
    sort_order INTEGER DEFAULT 0,
    page_offset INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_documents_case ON documents(case_id, sort_order);

-- 3. 统一证据锚点表（导图卡片、未来 外部工具 提纲/Excel/文书均指向此表）
CREATE TABLE IF NOT EXISTS anchors (
    id TEXT PRIMARY KEY,
    doc_md5 TEXT NOT NULL REFERENCES documents(md5) ON DELETE CASCADE,
    page INTEGER NOT NULL,              -- 1-based PDF 物理页码
    rect_x1 REAL NOT NULL,              -- PDF 坐标系：原点左下，单位 pt
    rect_y1 REAL NOT NULL,
    rect_x2 REAL NOT NULL,
    rect_y2 REAL NOT NULL,
    subtype TEXT DEFAULT 'Square',      -- Square | Highlight | FreeText
    color TEXT DEFAULT '#C83E37',       -- #C83E37(疑问) | #2B6CB0(重点) | #8A949E(普通)
    quote_text TEXT DEFAULT '',
    crop_image TEXT,
    external_chunk_id TEXT,             -- 预留：外部工具 L2 chunk_id
    external_line_ids TEXT,             -- 预留：JSON 数组，如 "[12,13,14]"
    external_source_ref TEXT,           -- 预留：如 "R003" / "E012"
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_anchors_doc_page ON anchors(doc_md5, page);
CREATE INDEX IF NOT EXISTS idx_anchors_chunk ON anchors(external_chunk_id);

-- 4. 思维导图节点表
CREATE TABLE IF NOT EXISTS cards (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES cards(id) ON DELETE CASCADE,  -- NULL = 根节点
    sort_index REAL NOT NULL,           -- 浮点排序，任意位置 O(1) 插入
    heading_level INTEGER DEFAULT 0,    -- 1=一级枝 2=二级枝 0=普通/摘录卡
    content TEXT NOT NULL DEFAULT '',
    summary TEXT DEFAULT '',
    color TEXT DEFAULT '#8A949E',
    tags TEXT DEFAULT '[]',
    anchor_id TEXT REFERENCES anchors(id) ON DELETE SET NULL,
    is_expanded INTEGER DEFAULT 1,
    float_origin TEXT,  -- NULL = tree, previous parent = detached in place, empty = freely moved
    custom_dx REAL DEFAULT 0,
    custom_dy REAL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cards_parent ON cards(parent_id, sort_index);
CREATE INDEX IF NOT EXISTS idx_cards_anchor ON cards(anchor_id);

-- 元信息（schema 版本、首次建立时间）
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT
);
