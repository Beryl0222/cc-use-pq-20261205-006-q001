import { distance, type Point } from '../capture/schema.js';

/**
 * 路径几何：把“可能反射的边界”表示为平面线段。
 * 这些函数只解释实测时差可能对应的传播路径，不会生成或修改任何采样。
 */
export interface Segment {
  a: Point;
  b: Point;
}

export function segmentVector(segment: Segment): Point {
  return {x: segment.b.x - segment.a.x, y: segment.b.y - segment.a.y};
}

export function segmentLength(segment: Segment): number {
  return distance(segment.a, segment.b);
}

/** 点 p 到线段所在无限直线的投影参数 t（Q=a+t*(b-a)，未截断）。 */
export function lineParameter(p: Point, segment: Segment): number {
  const d = segmentVector(segment);
  const length2 = d.x * d.x + d.y * d.y;
  if (length2 < 1e-12) return 0;
  return ((p.x - segment.a.x) * d.x + (p.y - segment.a.y) * d.y) / length2;
}

export function projectionOnLine(p: Point, segment: Segment): Point {
  const t = lineParameter(p, segment);
  const d = segmentVector(segment);
  return {x: segment.a.x + t * d.x, y: segment.a.y + t * d.y};
}

/** 点关于边界所在直线的镜像（镜像法求反射路径）。 */
export function mirrorAcrossLine(p: Point, segment: Segment): Point {
  const foot = projectionOnLine(p, segment);
  return {x: 2 * foot.x - p.x, y: 2 * foot.y - p.y};
}

function intersectLines(p1: Point, p2: Point, q1: Point, q2: Point): Point | null {
  const rx = p2.x - p1.x, ry = p2.y - p1.y;
  const sx = q2.x - q1.x, sy = q2.y - q1.y;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-12) return null;
  const qpx = q1.x - p1.x, qpy = q1.y - p1.y;
  const t = (qpx * sy - qpy * sx) / denominator;
  return {x: p1.x + t * rx, y: p1.y + t * ry};
}

export interface ReflectionPath {
  /** 采用的折点（镜面反射点或线段端点）。 */
  point: Point;
  /** 折点在线段参数上的位置；镜面反射点落在线段内时处于 [0,1]。 */
  parameter: number;
  /** 镜面反射点是否真的落在边界线段上。 */
  onSegment: boolean;
  /** 源→折点→设备的总路径长度（米）。 */
  pathLength: number;
  /** 是否使用了物理镜面反射（否则取最近端点的折线）。 */
  specular: boolean;
}

function pointOnSegment(p: Point, a: Point, b: Point, eps = 1e-7): boolean {
  const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
  if (Math.abs(cross) > 1e-6) return false;
  return p.x >= Math.min(a.x, b.x) - eps && p.x <= Math.max(a.x, b.x) + eps
    && p.y >= Math.min(a.y, b.y) - eps && p.y <= Math.max(a.y, b.y) + eps;
}

/**
 * 计算源 source 经边界 segment 到达设备 station 的最短折线路径。
 * 镜面反射点在线段内、且展开后落在设备到镜像源的连线段上时，标记 specular=true；
 * 否则路径仍取边界线上的最小折点（或退化为端点折线），并明确标记非镜面闭合，
 * 供复核员判断该边界位置能否解释此到达。
 */
export function reflectionPath(source: Point, station: Point, segment: Segment): ReflectionPath {
  const mirrorSource = mirrorAcrossLine(source, segment);
  const crossing = intersectLines(station, mirrorSource, segment.a, segment.b);
  if (crossing) {
    const t = lineParameter(crossing, segment);
    if (t >= -1e-9 && t <= 1 + 1e-9) {
      const q = {
        x: segment.a.x + Math.min(1, Math.max(0, t)) * (segment.b.x - segment.a.x),
        y: segment.a.y + Math.min(1, Math.max(0, t)) * (segment.b.y - segment.a.y),
      };
      // 物理镜面反射还要求源与设备在边界同侧：展开后 Q 位于设备与镜像源之间。
      const properSpecular = pointOnSegment(q, station, mirrorSource);
      return {point: q, parameter: t, onSegment: true, specular: properSpecular,
        pathLength: distance(source, q) + distance(q, station)};
    }
  }
  const viaA = distance(source, segment.a) + distance(segment.a, station);
  const viaB = distance(source, segment.b) + distance(segment.b, station);
  const useA = viaA <= viaB;
  return {
    point: useA ? segment.a : segment.b,
    parameter: useA ? 0 : 1,
    onSegment: false,
    specular: false,
    pathLength: Math.min(viaA, viaB),
  };
}

export function reflectedDistance(source: Point, station: Point, segment: Segment): number {
  return reflectionPath(source, station, segment).pathLength;
}
