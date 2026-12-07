import { compareIds, expect, type Profile } from '../capture/schema.js';
import { extract, gaps, type Timeline } from '../capture/timeline.js';
import { groupPairDelays } from '../localize/association.js';
import type { Analysis, Event } from '../localize/events.js';
import { Search, type PathModel, type Position } from '../localize/geometry.js';
import { reflectionPath } from '../localize/pathmodel.js';
import type { Delay, DelayPeak } from '../signal/delay.js';
import { bindingProblems, pointInPolygon, type PathClues, type ZoneLink } from './paths.js';

/** 次峰得分达到主峰的该比例时，视为近乎等强的竞争峰。 */
const NEAR_EQUAL_SCORE_RATIO = 0.85;
/** 与主峰滞后差达到该采样数，才算另一个到达簇（小于相关主瓣宽度的近邻峰是旁瓣/插值）。 */
const DISTINCT_PEAK_SEPARATION = 12;
/** 较远竞争峰进入争议判定的最低得分比。 */
const DISTINCT_SCORE_RATIO = 0.5;

export interface PeakView {
  lag: number;
  score: number;
  coverage: number;
  rank: 'primary' | 'alternative';
  index: number;
}

function pairDispute(delay: Delay): {disputed: boolean; reason: string | null} {
  if (!delay.primary) return {disputed:false, reason:null};
  const primary = delay.primary;
  const nearEqual = delay.alternatives.find(peak=>peak.score/primary.score >= NEAR_EQUAL_SCORE_RATIO);
  const distinct = delay.alternatives.find(peak=>
    Math.abs(peak.lag-primary.lag) >= DISTINCT_PEAK_SEPARATION
    && peak.score/primary.score >= DISTINCT_SCORE_RATIO);
  if (nearEqual) {
    return {disputed:true, reason:`主峰 lag=${primary.lag.toFixed(1)}（score ${primary.score.toFixed(2)}）与近乎等强的次峰 lag=${nearEqual.lag.toFixed(1)}（score ${nearEqual.score.toFixed(2)}）竞争`};
  }
  if (distinct) {
    return {disputed:true, reason:`主峰 lag=${primary.lag.toFixed(1)}（score ${primary.score.toFixed(2)}）之外存在相距 ${Math.abs(distinct.lag-primary.lag).toFixed(0)} 采样的竞争峰 lag=${distinct.lag.toFixed(1)}（score ${distinct.score.toFixed(2)}），可能是另一到达`};
  }
  return {disputed:false, reason:null};
}

function ledgerPair(delay: Delay, reviewMeasured: boolean): PairLedger {
  const peaks = peakViews(delay);
  const ratio = delay.ambiguity;
  const dispute = pairDispute(delay);
  return {
    pair: delay.left + '/' + delay.right, left: delay.left, right: delay.right,
    status: delay.status, window: delay.window, maximumLag: delay.maximumLag, peaks,
    adoptedLag: delay.primary?.lag ?? null, ambiguity: ratio,
    disputed: dispute.disputed, disputeReason: dispute.reason, reviewMeasured,
  };
}

export interface PairLedger {
  pair: string;
  left: string;
  right: string;
  status: Delay['status'];
  window: { start: number; length: number };
  maximumLag: number;
  peaks: PeakView[];
  adoptedLag: number | null;
  ambiguity: number | null;
  disputed: boolean;
  disputeReason: string | null;
  /** 该台账是否由复核环节按早段窗口重新测量（事件本身不足 quorum 时）。 */
  reviewMeasured: boolean;
}

export interface StationGap {
  start: number;
  end: number;
  missing: number;
}

export interface StationTime {
  station: string;
  detectionId: string | null;
  segment: { start: number; end: number } | null;
  /** 关联检测给出的公共采样峰时间（真正进入定位的各站时间）。 */
  peakTime: number | null;
  peakEnergy: number | null;
  coverage: number | null;
  adoptedTime: number | null;
  timeStatus: 'used' | 'unconfirmed-gap' | 'absent';
  reason: string | null;
  gaps: StationGap[];
}

export interface EvidenceGap {
  station: string;
  segment: { start: number; end: number };
  kind: 'null-interval' | 'coverage-shortfall';
  missingSamples: number;
  coverage: number | null;
  reason: string;
}

export type InterpretationRole = 'certified-direct' | 'naive-primary' | 'clue-reflected' | 'unresolved';

export interface Interpretation {
  id: string;
  title: string;
  model: 'direct' | 'reflected';
  eventId: string;
  reflectorId?: string;
  adoption: { pair: string; lag: number; score: number; choice: 'primary' | 'review-measurement' }[];
  position: Position;
  zoneLinks: ZoneLink[];
  reachable: boolean | null;
  role: InterpretationRole;
  reflectorCheck?: {
    reflector: string;
    rms: number | null;
    maxAbsError: number | null;
    specularStations: number;
    totalStations: number;
    specularAll: boolean;
  };
  notes: string[];
}

export interface EventReview {
  eventId: string;
  groupStart: number;
  groupEnd: number;
  belowQuorum: boolean;
  stations: StationTime[];
  pairs: PairLedger[];
  evidenceGaps: EvidenceGap[];
  interpretations: Interpretation[];
}

export interface RegionCandidate {
  id: string;
  label: string;
  eventId: string;
  model: 'direct' | 'reflected';
  reflectorId?: string;
  x: number | null;
  y: number | null;
  status: Position['status'];
  rms: number | null;
  reachable: boolean | null;
  zones: string[];
  evidenceRole: InterpretationRole;
  supportingPairs: string[];
  stationTimes: { station: string; time: number | null }[];
  disputedPairs: string[];
  gaps: EvidenceGap[];
}

export interface CaseDispute {
  pair: string;
  reason: string;
  readings: {
    eventId: string;
    adoptedLag: number | null;
    primaryScore: number | null;
    clusterStart: number;
    clusterEnd: number;
    stationPeaks: Record<string, number | null>;
    pairDisputed: boolean;
  }[];
}

export type Verdict = 'credible' | 'needs-review' | 'unconstrained';

export interface CaseReview {
  capture: string;
  source: string;
  rate: number;
  speed: number;
  clues: { id: string; reachable: string[]; reflectors: { id: string; kind: string }[] } | null;
  scopeEvent: string | null;
  events: EventReview[];
  regions: RegionCandidate[];
  disputedPairs: CaseDispute[];
  evidenceGaps: EvidenceGap[];
  verdict: Verdict;
  verdictReasons: string[];
  policy: string[];
}

export const REVIEW_POLICY = [
  '路径线索（可达片区、可能反射边界）只约束到达解释的可行范围，不生成、不修改任何实测时差或各站时间。',
  '一对设备最早的峰不一定是两站直达声；某站早段缺测时只保留缺口与未确认原因，不能仅凭另一站听到就补出早峰。',
  '较弱峰在具备充分独立设备证据（达到 quorum 站数与 minimumPairs 对）时，可用同一套均匀声速 TDOA 网格解释重新判断片区。',
  '两个片区都能解释当前资料时保持 needs-review（待核）；区域外的强解保留为排查证据，不直接丢弃。',
];

function peakViews(delay: Delay): PeakView[] {
  const views: PeakView[] = [];
  if (delay.primary) {
    views.push({lag:delay.primary.lag, score:delay.primary.score, coverage:delay.primary.coverage,
      rank:'primary', index:0});
  }
  delay.alternatives.forEach((peak: DelayPeak, i) => {
    views.push({lag:peak.lag, score:peak.score, coverage:peak.coverage, rank:'alternative', index:i+1});
  });
  return views;
}

function auditStationGaps(timeline: Timeline, event: Event, profile: Profile, expand: number): {
  stations: StationTime[]; gaps: EvidenceGap[];
} {
  const {capture} = timeline;
  const auditStart = Math.max(0, event.group.start - expand);
  const auditEnd = Math.min(capture.length, event.group.end + expand);
  const detectionByStation = new Map(event.group.detections.map(row => [row.station, row]));
  const stations: StationTime[] = [];
  const gapsOut: EvidenceGap[] = [];
  for (const channel of timeline.channels) {
    const id = channel.station.id;
    const detection = detectionByStation.get(id);
    const nullRuns = gaps(channel, auditStart, auditEnd);
    const window = extract(channel, auditStart, auditEnd - auditStart);
    const stationGaps: StationGap[] = nullRuns.map(run => ({
      start: run.start, end: run.end, missing: run.end - run.start,
    }));
    for (const run of nullRuns) {
      gapsOut.push({
        station: id, segment: {start:run.start,end:run.end}, kind:'null-interval',
        missingSamples: run.end - run.start, coverage: window.coverage,
        reason: `公共采样 ${run.start}–${run.end} 为缺失（null），该段到达无法确认`,
      });
    }
    if (window.coverage < profile.minCoverage && nullRuns.length === 0) {
      gapsOut.push({
        station: id, segment:{start:auditStart,end:auditEnd}, kind:'coverage-shortfall',
        missingSamples: Math.round((1-window.coverage)*(auditEnd-auditStart)), coverage: window.coverage,
        reason: `审计窗覆盖率 ${window.coverage.toFixed(2)} 低于 ${profile.minCoverage}`,
      });
    }
    if (detection) {
      stations.push({
        station:id, detectionId:detection.id, segment:{start:detection.start,end:detection.end},
        peakTime:detection.peak, peakEnergy:detection.peakEnergy, coverage:detection.coverage,
        adoptedTime:detection.peak, timeStatus:'used', reason:null, gaps:stationGaps,
      });
    } else if (nullRuns.length) {
      const longest = stationGaps.reduce((a,b)=>b.missing>a.missing?b:a,stationGaps[0]);
      stations.push({
        station:id, detectionId:null, segment:null, peakTime:null, peakEnergy:null,
        coverage:null, adoptedTime:null, timeStatus:'unconfirmed-gap',
        reason:`该站在此到达簇没有检测记录；早段 ${longest.start}–${longest.end} 缺测，不能用其他设备的到达补出`,
        gaps:stationGaps,
      });
    } else {
      stations.push({
        station:id, detectionId:null, segment:null, peakTime:null, peakEnergy:null,
        coverage:null, adoptedTime:null, timeStatus:'absent',
        reason:'该站在此到达簇时间窗内没有检测记录', gaps:stationGaps,
      });
    }
  }
  return {stations, gaps:gapsOut};
}

function zoneLinksFor(position: Position, clues: PathClues | null): ZoneLink[] {
  if (!clues || !position.best) return [];
  // 保留 outside 判定：复核视图需要明确看到候选片区落在哪个可达片区之外。
  return clues.reachable.map(zone => ({
    zone: zone.id, relation: pointInPolygon({x:position.best!.x,y:position.best!.y}, zone.polygon),
  }));
}

function makeInterpretation(
  id: string, title: string, model: Interpretation['model'], event: Event,
  position: Position, links: ZoneLink[], role: InterpretationRole,
  readings: Delay[], reviewMeasured: boolean, reflectorId?: string,
  reflectorCheck?: Interpretation['reflectorCheck'],
): Interpretation {
  const adoption = readings.filter(delay=>delay.primary).map(delay=>({
    pair:delay.left+'/'+delay.right, lag:delay.primary!.lag, score:delay.primary!.score,
    choice: reviewMeasured ? 'review-measurement' as const : 'primary' as const,
  }));
  const reachable = links.length===0 ? null : links.some(link=>link.relation==='inside');
  return {id,title,model,eventId:event.id,reflectorId,adoption,position,zoneLinks:links,
    reachable,role,reflectorCheck,notes:[]};
}

function reviewEvent(timeline: Timeline, analysis: Analysis, event: Event,
                    clues: PathClues | null): EventReview {
  const profile = analysis.profile;
  const search = new Search(timeline.capture.stations, timeline.capture.rate, profile);
  const reviewMeasured = event.delays.length === 0 && event.group.detections.length >= 2;
  const readings = event.delays.length > 0
    ? event.delays
    : reviewMeasured ? groupPairDelays(timeline, event.group, profile) : [];
  const pairs = readings.map(delay=>ledgerPair(delay, reviewMeasured));
  const {stations, gaps} = auditStationGaps(timeline, event, profile, profile.frame);
  const belowQuorum = event.group.detections.length < profile.quorum;

  const primaryPosition = event.delays.length > 0 ? event.position : search.solve(readings);
  const primaryLinks = zoneLinksFor(primaryPosition, clues);
  const primaryCertified = clues !== null
    && primaryPosition.status === 'located' && primaryPosition.best !== null
    && !belowQuorum && primaryPosition.usedPairs >= profile.minimumPairs
    && primaryLinks.some(link=>link.relation==='inside');
  const interpretations: Interpretation[] = [
    makeInterpretation(
      event.id+':primary', '每对设备最高分相关峰的默认直达解释', 'direct', event,
      primaryPosition, primaryLinks,
      primaryCertified ? 'certified-direct'
        : primaryPosition.best ? 'naive-primary' : 'unresolved',
      readings, reviewMeasured,
    ),
  ];

  // 反射重解释只针对默认直达解释未能认证可达片区的到达簇（典型即强晚到回声簇）；
  // 已被直达证据认证的事件不再套用反射模型，避免把干净直达时差误判成反射。
  if (clues && !primaryCertified) {
    const byId = new Map(timeline.capture.stations.map(station=>[station.id,station]));
    for (const reflector of clues.reflectors) {
      const segment = {a:reflector.a,b:reflector.b};
      const position = search.solve(readings, {kind:'reflected', segment});
      const links = zoneLinksFor(position, clues);
      let check: Interpretation['reflectorCheck'];
      if (position.best) {
        const used = new Map<string, boolean>();
        let maxAbsError = 0;
        for (const row of position.evidence) {
          maxAbsError = Math.max(maxAbsError, Math.abs(row.error));
          for (const id of [row.left, row.right]) {
            const station = byId.get(id);
            if (!station) continue;
            const path = reflectionPath(position.best!, station, segment);
            used.set(id, (used.get(id) ?? true) && path.specular);
          }
        }
        const values = [...used.values()];
        check = {
          reflector:reflector.id, rms:position.best.rms, maxAbsError,
          specularStations: values.filter(Boolean).length, totalStations: values.length,
          specularAll: values.length>0 && values.every(Boolean),
        };
      }
      const interpretation = makeInterpretation(
        event.id+':reflected:'+reflector.id,
        `把强晚到峰解释为边界 ${reflector.id} 的反射路径`, 'reflected', event,
        position, links, 'clue-reflected', readings, reviewMeasured, reflector.id, check,
      );
      if (check && !check.specularAll) {
        interpretation.notes.push('部分站点的镜面反射点落在边界线段之外，当前边界位置不能完整闭合该到达解释');
      }
      interpretations.push(interpretation);
    }
  }

  return {
    eventId:event.id, groupStart:event.group.start, groupEnd:event.group.end,
    belowQuorum, stations, pairs, evidenceGaps:gaps, interpretations,
  };
}

function buildCaseDisputes(reviews: EventReview[]): CaseDispute[] {
  const byPair = new Map<string, CaseDispute['readings']>();
  for (const review of reviews) {
    const peaksByStation = new Map(review.stations.map(row=>[row.station,row.peakTime]));
    for (const pair of review.pairs) {
      const readings = byPair.get(pair.pair) ?? [];
      readings.push({
        eventId:review.eventId, adoptedLag:pair.adoptedLag,
        primaryScore:pair.peaks[0]?.score ?? null,
        clusterStart:review.groupStart, clusterEnd:review.groupEnd,
        stationPeaks:Object.fromEntries([pair.left,pair.right].map(id=>[id,peaksByStation.get(id)??null])),
        pairDisputed:pair.disputed,
      });
      byPair.set(pair.pair, readings);
    }
  }
  const disputes: CaseDispute[] = [];
  for (const [pair, readings] of byPair) {
    const crossCluster = new Set(readings.map(row=>row.eventId)).size > 1;
    const singleWindow = readings.some(row=>row.pairDisputed);
    if (!crossCluster && !singleWindow) continue;
    let reason: string;
    if (crossCluster) {
      const parts = readings.map(row=>{
        const times = Object.entries(row.stationPeaks)
          .map(([station,time])=>`${station}峰@${time===null?'缺测':time}`).join('，');
        return `事件 ${row.eventId} 采用 lag=${row.adoptedLag===null?'无':row.adoptedLag.toFixed(1)}（${times}，簇 ${row.clusterStart}–${row.clusterEnd}）`;
      });
      const spans = readings.flatMap(row=>[row.clusterStart,row.clusterEnd]);
      const separation = Math.max(...spans)-Math.min(...spans);
      reason = `同一设备对在不同到达簇各有主峰：${parts.join('；')}。到达簇时间跨度约 ${separation} 采样，早峰不能自动等同于直达声。`;
    } else {
      const row = readings[0];
      const ledger = reviews.flatMap(r=>r.pairs).find(p=>p.pair===pair);
      reason = ledger?.disputeReason ?? '同一窗内多个相关峰强度相近，采用哪一个需要复核';
      void row;
    }
    disputes.push({pair, reason, readings});
  }
  return disputes.sort((a,b)=>compareIds(a.pair,b.pair));
}

function collectRegions(reviews: EventReview[]): RegionCandidate[] {
  const regions: RegionCandidate[] = [];
  let sequence = 0;
  for (const review of reviews) {
    const gaps = review.evidenceGaps;
    for (const interpretation of review.interpretations) {
      const best = interpretation.position.best;
      if (!best) continue;
      sequence++;
      regions.push({
        id:`region-${String(sequence).padStart(2,'0')}`,
        label:interpretation.title, eventId:review.eventId, model:interpretation.model,
        reflectorId:interpretation.reflectorId, x:best.x, y:best.y,
        status:interpretation.position.status, rms:best.rms,
        reachable:interpretation.reachable,
        zones:interpretation.zoneLinks.map(link=>`${link.zone}:${link.relation}`),
        evidenceRole:interpretation.role,
        supportingPairs:interpretation.position.evidence.map(row=>row.left+'/'+row.right),
        stationTimes:review.stations.filter(row=>row.adoptedTime!==null)
          .map(row=>({station:row.station,time:row.adoptedTime})),
        disputedPairs:review.pairs.filter(pair=>pair.disputed).map(pair=>pair.pair),
        gaps,
      });
    }
  }
  return regions;
}

function decideVerdict(reviews: EventReview[], clues: PathClues | null,
                       maxResidual: number): {verdict: Verdict; reasons: string[]} {
  if (!clues) {
    return {verdict:'unconstrained', reasons:[
      '未提供路径线索文件：本次复核按历史采集的原方式处理，即 analyze 的每对单峰选择与网格反演；不施加可达片区或反射边界约束。',
      `共整理 ${reviews.length} 个候选事件；峰台账与缺口仍在本结果中可供人工核查。`,
    ]};
  }
  const certified = reviews.flatMap(review=>review.interpretations
    .filter(item=>item.role==='certified-direct'));
  const certifiedZones = new Set<string>();
  for (const item of certified) {
    for (const link of item.zoneLinks) if (link.relation==='inside') certifiedZones.add(link.zone);
  }
  if (certified.length>0 && certifiedZones.size>=2) {
    return {verdict:'needs-review', reasons:[
      `两个以上可达片区（${[...certifiedZones].join('、')}）都存在满足残差与站数门的直达时差解释，当前资料不能唯一选定，保持待核。`,
    ]};
  }
  if (certified.length>0) {
    const reasons: string[] = [];
    for (const item of certified) {
      const best = item.position.best!;
      const review = reviews.find(r=>r.eventId===item.eventId)!;
      const usedStations = review.stations.filter(s=>s.timeStatus==='used').length;
      const zone = item.zoneLinks.find(link=>link.relation==='inside')?.zone ?? '?';
      reasons.push(`直达解释 ${item.eventId} 采用 ${item.adoption.length} 对实测时差、${usedStations} 台设备，在可达片区 ${zone} 内定位 (${best.x.toFixed(1)}, ${best.y.toFixed(1)}) m，rms=${best.rms.toFixed(2)} 采样，独立设备证据充分，片区可信。`);
    }
    const reflected = reviews.flatMap(r=>r.interpretations.filter(i=>i.model==='reflected'));
    const closed = reflected.filter(item=>item.reflectorCheck?.specularAll
      && item.position.best && item.reachable===true && item.position.best.rms<=maxResidual);
    if (closed.length) {
      const item = closed[0];
      reasons.push(`强晚到峰经边界 ${item.reflectorId} 的反射模型用同一套 TDOA 网格重新解释后回到同一可达片区（rms=${item.position.best!.rms.toFixed(2)}），回声与直达指向同一声源；跨山脊解是把回声峰误当直达峰的镜像产物。`);
    } else if (reflected.length) {
      reasons.push('所给反射边界未能把强晚到峰完整闭合回可达片区（边界位置或反射解释存在争议）；但直达证据独立成立，移动线索边界不会改变实测时差给出的可信片区，争议反射解保留待核。');
    }
    const gapCount = reviews.reduce((n,r)=>n+r.evidenceGaps.length,0);
    if (gapCount) reasons.push(`台账同时保留 ${gapCount} 段缺测/覆盖不足记录，未用其他设备时间补峰。`);
    return {verdict:'credible', reasons};
  }

  const reasons: string[] = ['没有任何直达解释同时满足站数、成对数量、残差门与可达片区约束，原先可信的片区不能凭当前资料维持。'];
  for (const review of reviews) {
    if (review.belowQuorum) {
      reasons.push(`事件 ${review.eventId} 只有 ${review.stations.filter(s=>s.timeStatus==='used').length} 台设备形成到达簇，低于 quorum；弱早峰缺少充分的独立设备证据。`);
    }
    for (const gap of review.evidenceGaps) {
      reasons.push(`证据不足：${gap.station} 在 ${gap.segment.start}–${gap.segment.end} 采样段${gap.reason}。`);
    }
    for (const item of review.interpretations) {
      if (item.role==='naive-primary' && item.position.best) {
        reasons.push(`默认主峰解释 ${review.eventId} 的 ${item.adoption.length} 对时差给出 ${item.position.status} 片区 (${item.position.best.x.toFixed(1)}, ${item.position.best.y.toFixed(1)})，位于可达片区之外或未获直达质量门支持。`);
      }
      if (item.role==='clue-reflected' && item.position.best) {
        reasons.push(`边界 ${item.reflectorId} 的反射条件解释给出 (${item.position.best.x.toFixed(1)}, ${item.position.best.y.toFixed(1)})（可达判定：${item.reachable===null?'无线索':item.reachable?'区内':'区外'}，镜面闭合：${item.reflectorCheck?.specularAll?'是':'否'}），它依赖路径线索，不能单独作为实测结论。`);
      }
    }
  }
  reasons.push('跨山脊强回声片区与山脚弱早到片区都仍能解释部分当前资料，按规则保持待核（needs-review）。');
  return {verdict:'needs-review', reasons};
}

export function reviewPaths(timeline: Timeline, analysis: Analysis, clues: PathClues | null,
                           opts: {eventId?: string} = {}): CaseReview {
  if (clues) {
    const problems = bindingProblems(clues, timeline.capture.id, timeline.signature);
    expect(problems.length===0,'paths',problems.join('；'));
  }
  const scoped = opts.eventId
    ? (() => {
        const event = analysis.events.find(row=>row.id===opts.eventId);
        expect(Boolean(event),'event','没有该事件');
        return [event!];
      })()
    : analysis.events;
  const reviews = scoped.map(event=>reviewEvent(timeline, analysis, event, clues));
  const regions = collectRegions(reviews);
  const disputedPairs = buildCaseDisputes(reviews);
  const evidenceGaps = reviews.flatMap(review=>review.evidenceGaps);
  const {verdict,reasons} = decideVerdict(reviews, clues, analysis.profile.maximumResidual);
  return {
    capture:analysis.capture, source:analysis.source, rate:analysis.rate, speed:analysis.profile.speed,
    clues: clues ? {
      id:clues.id, reachable:clues.reachable.map(zone=>zone.id),
      reflectors:clues.reflectors.map(r=>({id:r.id,kind:r.kind})),
    } : null,
    scopeEvent:opts.eventId ?? null,
    events:reviews, regions, disputedPairs, evidenceGaps,
    verdict, verdictReasons:reasons, policy:REVIEW_POLICY,
  };
}

/**
 * 通用峰选择重判：用调用方指定的峰（按 PairLedger.peaks 的 index）替换每对的主峰，
 * 再跑同一套 Search 网格解释。用于复核员对争议配对做“同一套到达解释”的试算。
 */
export function solveWithPeakChoice(
  timeline: Timeline, analysis: Analysis, eventId: string,
  choice: Record<string, number>, model: PathModel = {kind:'direct'},
): Position {
  const event = analysis.events.find(row=>row.id===eventId);
  expect(Boolean(event),'event','没有该事件');
  const readings = event!.delays.length ? event!.delays
    : groupPairDelays(timeline, event!.group, analysis.profile);
  const adapted: Delay[] = readings.map(delay=>{
    const index = choice[delay.left+'/'+delay.right] ?? 0;
    const all = [delay.primary, ...delay.alternatives].filter((peak): peak is DelayPeak=>peak!==null);
    const picked = all[Math.min(index, all.length-1)] ?? delay.primary;
    if (!picked) return {...delay, primary:null, weight:0};
    const rest = all.filter(peak=>peak!==picked);
    const ratio = rest.length ? rest[0].score/picked.score : 0;
    return {...delay, primary:{...picked}, alternatives:rest.slice(0,3),
      ambiguity:rest.length ? ratio : null,
      weight:picked.coverage*picked.score*(1-.6*Math.min(1,ratio))};
  });
  const search = new Search(timeline.capture.stations, timeline.capture.rate, analysis.profile);
  return search.solve(adapted, model);
}
