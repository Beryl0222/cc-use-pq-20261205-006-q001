import { array, compareIds, expect, identifier, object, point, real, type Point } from '../capture/schema.js';

/**
 * 路径线索（path clues）：复核员掌握的地形与可达性解释。
 *
 * 纪律：线索只约束“一种到达解释在地理上是否可行”，
 * 不参与相关峰提取、不生成时差、也不能代替任何一站的实测样本。
 * 因此本模块只做录入、校验与几何判定，不读取音频。
 */

export interface ReachableZone {
  id: string;
  polygon: Point[];
  basis?: string;
}

export interface ReflectorClue {
  id: string;
  kind: string;
  /** 可能反射边界的两个端点（平面米），如一条山脊线。 */
  a: Point;
  b: Point;
  /** 反射面朝向：-1/0/1 仅作复核备注，不参与反演。 */
  face?: number;
  note?: string;
}

export interface PathClues {
  id: string;
  /** 绑定的采集 id；提供时必须与当前采集一致。 */
  capture?: string;
  /** 绑定的采集摘要 sha256；提供时必须与 Timeline.signature 一致。 */
  source?: string;
  updated?: string;
  reachable: ReachableZone[];
  reflectors: ReflectorClue[];
  note?: string;
}

function polygon(value: unknown, path: string): Point[] {
  const rows = array(value, path, 3, 32).map((entry, i) => point(entry, `${path}[${i}]`));
  let twiceArea = 0;
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i], b = rows[(i + 1) % rows.length];
    expect(a.x !== b.x || a.y !== b.y, path, '区域包含重复相邻顶点');
    twiceArea += a.x * b.y - a.y * b.x;
  }
  expect(Math.abs(twiceArea) > 1e-8, path, '可达片区面积必须非零，顶点按边界顺序提供');
  return rows;
}

function optionalText(value: unknown, field: string, max = 200): string | undefined {
  if (value === undefined || value === null) return undefined;
  expect(typeof value === 'string' && value.length <= max, field, `需要不超过 ${max} 字的文本`);
  return value;
}

export function readPathClues(value: unknown): PathClues {
  const v = object(value, 'paths');
  const id = identifier(v.id, 'paths.id');
  const capture = v.capture === undefined || v.capture === null
    ? undefined : identifier(v.capture, 'paths.capture');
  const source = v.source === undefined || v.source === null ? undefined : v.source;
  expect(source === undefined || (typeof source === 'string' && /^[a-f0-9]{64}$/.test(source)),
    'paths.source', '需要采集摘要的 64 位十六进制值');
  const updated = optionalText(v.updated, 'paths.updated', 40);
  const note = optionalText(v.note, 'paths.note', 500);
  const reachable = array(v.reachable ?? [], 'paths.reachable', 0, 32).map((raw, i) => {
    const path = `paths.reachable[${i}]`;
    const row = object(raw, path);
    return {
      id: identifier(row.id, path + '.id'),
      polygon: polygon(row.polygon, path + '.polygon'),
      basis: optionalText(row.basis, path + '.basis', 300),
    };
  }).sort((a, b) => compareIds(a.id, b.id));
  expect(new Set(reachable.map(row => row.id)).size === reachable.length, 'paths.reachable', '可达片区编号重复');
  const reflectors = array(v.reflectors ?? [], 'paths.reflectors', 0, 32).map((raw, i) => {
    const path = `paths.reflectors[${i}]`;
    const row = object(raw, path);
    const a = point(row.a, path + '.a');
    const b = point(row.b, path + '.b');
    expect(Math.hypot(a.x - b.x, a.y - b.y) > 1e-6, path, '反射边界两端点不能重合');
    const face = row.face === undefined || row.face === null ? undefined : real(row.face, path + '.face', -1, 1);
    return {
      id: identifier(row.id, path + '.id'),
      kind: typeof row.kind === 'string' && /^[a-zA-Z0-9_-]{1,24}$/.test(row.kind) ? row.kind : 'boundary',
      a, b, face, note: optionalText(row.note, path + '.note', 300),
    };
  }).sort((a, b) => compareIds(a.id, b.id));
  expect(new Set(reflectors.map(row => row.id)).size === reflectors.length, 'paths.reflectors', '反射边界编号重复');
  expect(reachable.length + reflectors.length > 0, 'paths', '至少提供一个可达片区或反射边界线索');
  return {id, capture, source, updated, reachable, reflectors, note};
}

export type ZoneRelation = 'inside' | 'boundary' | 'outside';

function onSegmentEdge(a: Point, b: Point, p: Point): boolean {
  const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
  if (Math.abs(cross) > 1e-8) return false;
  return p.x >= Math.min(a.x, b.x) - 1e-8 && p.x <= Math.max(a.x, b.x) + 1e-8
    && p.y >= Math.min(a.y, b.y) - 1e-8 && p.y <= Math.max(a.y, b.y) + 1e-8;
}

export function pointInPolygon(p: Point, polygon: Point[]): ZoneRelation {
  for (let i = 0; i < polygon.length; i++) {
    if (onSegmentEdge(polygon[i], polygon[(i + 1) % polygon.length], p)) return 'boundary';
  }
  let present = false;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i], b = polygon[(i + 1) % polygon.length];
    if ((p.y < a.y) === (p.y < b.y)) continue;
    const limit = (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x;
    if (p.x < limit) present = !present;
  }
  return present ? 'inside' : 'outside';
}

export interface ZoneLink {
  zone: string;
  relation: ZoneRelation;
}

export function classifyZones(p: Point, zones: readonly ReachableZone[]): ZoneLink[] {
  return zones.map(zone => ({zone: zone.id, relation: pointInPolygon(p, zone.polygon)}))
    .filter(link => link.relation !== 'outside');
}

export function cluesSummary(clues: PathClues) {
  return {
    id: clues.id,
    capture: clues.capture ?? null,
    source: clues.source ?? null,
    updated: clues.updated ?? null,
    note: clues.note ?? null,
    reachable: clues.reachable.map(zone => ({
      id: zone.id, vertices: zone.polygon.length,
      west: Math.min(...zone.polygon.map(p => p.x)), east: Math.max(...zone.polygon.map(p => p.x)),
      south: Math.min(...zone.polygon.map(p => p.y)), north: Math.max(...zone.polygon.map(p => p.y)),
      basis: zone.basis ?? null,
    })),
    reflectors: clues.reflectors.map(r => ({
      id: r.id, kind: r.kind,
      a: r.a, b: r.b, length: Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y),
      face: r.face ?? null, note: r.note ?? null,
    })),
  };
}

/** 线索与采集的绑定核验；不匹配时返回问题列表（由调用方决定如何报错）。 */
export function bindingProblems(clues: PathClues, captureId: string, signature: string): string[] {
  const problems: string[] = [];
  if (clues.capture !== undefined && clues.capture !== captureId) {
    problems.push(`线索绑定采集 ${clues.capture}，当前采集为 ${captureId}`);
  }
  if (clues.source !== undefined && clues.source !== signature) {
    problems.push('线索绑定的采集摘要与当前录音不一致');
  }
  return problems;
}
