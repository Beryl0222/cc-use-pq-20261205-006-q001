import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCapture, readProfile, type Capture, type Profile, type Station } from '../src/capture/schema.js';
import { Timeline } from '../src/capture/timeline.js';
import { evaluate, type Analysis } from '../src/localize/events.js';
import { reviewPaths, type CaseReview } from '../src/survey/adjudicate.js';
import type { PathClues } from '../src/survey/paths.js';
import { profileInput } from './fixture.js';

/**
 * 路径复核专用合成样例（全部为虚构设备与合成声波，确定性随机噪声）。
 *
 * 地理与到达设计（rate=4000, speed=343）：
 * - 真实晨鸣源 S=(8,24)，在西侧山脚可达片区 foot-zone 内；
 * - 靠坡两台 slope-n=(44,32)、slope-s=(44,16) 距山脊边界 x=72 约 28m，
 *   先收到弱直达（amp 5200），约 648 采样后收到更响的反射回声（amp 26000）；
 * - gap-c=(30,12) 的早段直达窗被整段置 null（早段缺测），只留下强回声；
 * - direct-d=(28,34) 没有回声，干净记录强直达，是弱早峰的独立设备证据。
 * 强回声时差按 x=72 边界的镜像源 (136,24) 合成，默认单峰反演会把位置推到山脊另一侧。
 */
export const PATH_RATE = 4000;
export const PATH_LENGTH = 18000;
export const PATH_T0 = 2200;
export const PATH_CHIRP_LEN = 180;
export const PATH_SPEED = 343;
export const PATH_SOURCE = {x: 8, y: 24};
export const PATH_RIDGE = 72;
export const PATH_REACHABLE_EAST = 52;

export const PATH_STATIONS: Station[] = [
  {id:'slope-n', x:44, y:32, offset:0, gain:1, region:'slope'},
  {id:'slope-s', x:44, y:16, offset:0, gain:1, region:'slope'},
  {id:'gap-c', x:30, y:12, offset:0, gain:1, region:'foot'},
  {id:'direct-d', x:28, y:34, offset:0, gain:1, region:'foot'},
];

/** gap-c 早段缺测区间（公共采样，含端点语义为 [from,to) 置 null）。 */
export const PATH_GAP_C = {from: PATH_T0 + 220, to: PATH_T0 + 560};
/** 移去最后一段独立早到证据时，direct-d 的早段缺测区间。 */
export const PATH_GAP_D = {from: PATH_T0 + 120, to: PATH_T0 + 560};

export interface PathScenarioOptions {
  /** 把 direct-d 的直达早段也置为缺失（移去最后独立早到证据）。 */
  gapDirect?: boolean;
  /** gap-c 是否保留早段缺测（默认 true）。 */
  gapC?: boolean;
  /** 合成回声时使用的反射边界 x（默认与线索基线一致 72）。 */
  ridge?: number;
  weakAmplitude?: number;
  echoAmplitude?: number;
  noiseAmplitude?: number;
}

function seededNoise(seed: number) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return ((value >>> 8) / 0xffffff) * 2 - 1;
  };
}

function morningChirp(t: number): number {
  const rate = PATH_RATE;
  const length = PATH_CHIRP_LEN;
  if (t < 0 || t >= length) return 0;
  const scale = Math.sin(Math.PI * t / length) ** 2;
  const chirp = 2 * Math.PI * ((470 + 11 % 40) * t / rate + 2.0 * t * t / (rate * 2));
  const upper = 2 * Math.PI * (1150 * t / rate + 1.4 * t * t / (rate * 2));
  return scale * (Math.sin(chirp) * .8 + Math.sin(upper + .25) * .18
    + Math.sin(2 * Math.PI * 760 * t / rate) * .12);
}

function distance(a: {x:number;y:number}, b: {x:number;y:number}): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function buildPathCapture(options: PathScenarioOptions = {}): Capture {
  const gapDirect = options.gapDirect ?? false;
  const gapC = options.gapC ?? true;
  const ridge = options.ridge ?? PATH_RIDGE;
  const weakAmp = options.weakAmplitude ?? 5200;
  const echoAmp = options.echoAmplitude ?? 26000;
  const noiseAmp = options.noiseAmplitude ?? 42;
  const mirrorSource = {x: 2 * ridge - PATH_SOURCE.x, y: PATH_SOURCE.y};
  const factor = PATH_RATE / PATH_SPEED;

  const amplitudePlan: Record<string, {direct:number; echo:number}> = {
    'slope-n': {direct: weakAmp, echo: echoAmp},
    'slope-s': {direct: weakAmp, echo: echoAmp},
    'gap-c': {direct: 0, echo: Math.round(echoAmp * 0.85)},
    'direct-d': {direct: 15000, echo: 0},
  };

  const blocks = PATH_STATIONS.map((mic, stationIndex) => {
    const pcm: (number | null)[] = new Array(PATH_LENGTH).fill(0);
    const noise = seededNoise(101 + stationIndex);
    for (let t = 0; t < PATH_LENGTH; t++) pcm[t] = Math.round(noise() * noiseAmp);
    const addArrival = (pathPoint: {x:number;y:number}, amplitude: number) => {
      if (amplitude <= 0) return;
      const travel = Math.round(distance(pathPoint, mic) * factor);
      for (let t = 0; t < PATH_CHIRP_LEN; t++) {
        const index = PATH_T0 + travel + t;
        if (index >= 0 && index < PATH_LENGTH) {
          pcm[index] = Math.round((pcm[index] ?? 0) + amplitude * morningChirp(t));
        }
      }
    };
    const plan = amplitudePlan[mic.id];
    addArrival(PATH_SOURCE, plan.direct);
    addArrival(mirrorSource, plan.echo);
    if (gapC && mic.id === 'gap-c') {
      for (let t = PATH_GAP_C.from; t < PATH_GAP_C.to; t++) pcm[t] = null;
    }
    if (gapDirect && mic.id === 'direct-d') {
      for (let t = PATH_GAP_D.from; t < PATH_GAP_D.to; t++) pcm[t] = null;
    }
    return {station: mic.id, start: mic.offset, pcm};
  });

  return readCapture({
    // 扰动变体仍是同一采集的改档复核（缺测段不同），保持采集 id 与线索绑定一致；
    // 内容摘要 signature 会随样本变化，线索默认只绑定采集 id。
    id: 'ridge-chorus-path-review',
    rate: PATH_RATE, length: PATH_LENGTH, stations: PATH_STATIONS, blocks,
  });
}

export function pathProfileInput(changes: Record<string, unknown> = {}) {
  const base = profileInput();
  const search = {
    west: 0, east: 150, south: 0, north: 50, step: 1,
    closures: [] as {west:number;east:number;south:number;north:number}[],
    ...(changes.search as Record<string, unknown> | undefined),
  };
  const rest = {...changes};
  delete rest.search;
  return {
    ...base,
    frame: 256, hop: 64, low: 390, high: 1450, quorum: 3, minCoverage: .75,
    energyRatio: 5, absoluteFloor: .00018, mergeGap: 128, minimumFrames: 2,
    speed: PATH_SPEED, minimumPairs: 3, maximumResidual: 3.5, ambiguityLoss: .32,
    separation: 9, episodeGap: 2000,
    ...rest,
    search,
  };
}

export function pathField(options: PathScenarioOptions = {}, profileChanges: Record<string, unknown> = {}) {
  const input = buildPathCapture(options);
  const timeline = new Timeline(input);
  const profile: Profile = readProfile(pathProfileInput(profileChanges), input);
  return {input, timeline, profile};
}

/** 基线路径线索：山脚可达片区 + x=ridge 的山脊反射边界。 */
export function pathClues(ridge: number = PATH_RIDGE): PathClues {
  return {
    id: `ridge-clues-x${ridge}`,
    capture: 'ridge-chorus-path-review',
    updated: '2026-12-07',
    note: '虚构地形线索：山脚可达片区与可能反射的山脊线；只约束解释范围，不是实测声音。',
    reachable: [{
      id: 'foot-zone',
      basis: '本次四台录音器覆盖的西侧山脚可达片区（山脊坡脚以西）',
      polygon: [
        {x:0, y:0}, {x:PATH_REACHABLE_EAST, y:0},
        {x:PATH_REACHABLE_EAST, y:50}, {x:0, y:50},
      ],
    }],
    reflectors: [{
      id: 'ridge-line', kind: 'ridge',
      a: {x:ridge, y:0}, b: {x:ridge, y:50}, face: -1,
      note: ridge === PATH_RIDGE ? '基线山脊边界（合成回声所用）' : `移动后的试算边界 x=${ridge}`,
    }],
  };
}

export interface PathCase {
  input: Capture;
  timeline: Timeline;
  profile: Profile;
  analysis: Analysis;
  review: CaseReview | null;
}

/** 一键构建样例并运行 analyze + 路径复核（测试与演示共用）。 */
export function pathCase(options: PathScenarioOptions = {}, clues: PathClues | null = pathClues()): PathCase {
  const {input, timeline, profile} = pathField(options);
  const analysis = evaluate(timeline, profile);
  const review = clues ? reviewPaths(timeline, analysis, clues) : reviewPaths(timeline, analysis, null);
  return {input, timeline, profile, analysis, review};
}

/** 把样例的输入/配置/线索写成 JSON，供真实 CLI 复跑。 */
export function writePathSample(directory: string): Record<string, string> {
  const files: Record<string, unknown> = {
    'capture-ridge.json': buildPathCapture(),
    'capture-ridge-no-direct.json': buildPathCapture({gapDirect:true}),
    'profile-ridge.json': pathProfileInput(),
    'paths-baseline.json': pathClues(PATH_RIDGE),
    'paths-boundary-moved.json': pathClues(60),
  };
  const paths: Record<string, string> = {};
  for (const [name, value] of Object.entries(files)) {
    const file = join(directory, name);
    writeFileSync(file, JSON.stringify(value, null, 2));
    paths[name] = file;
  }
  return paths;
}
