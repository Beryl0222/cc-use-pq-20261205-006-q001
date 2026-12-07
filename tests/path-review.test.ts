import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { evaluate } from '../src/localize/events.js';
import { Search } from '../src/localize/geometry.js';
import { distance } from '../src/capture/schema.js';
import type { Delay } from '../src/signal/delay.js';
import { readPathClues } from '../src/survey/paths.js';
import { reviewPaths, solveWithPeakChoice } from '../src/survey/adjudicate.js';
import { field } from './fixture.js';
import {
  PATH_GAP_C, PATH_GAP_D, PATH_RATE, PATH_RIDGE, PATH_SOURCE, PATH_STATIONS, PATH_REACHABLE_EAST,
  pathCase, pathClues, pathField, writePathSample,
} from './path-fixture.js';

const executable = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function runCli(args: string[]) {
  const ran = spawnSync(process.execPath, [executable, ...args], {encoding:'utf8', timeout:30000,
    maxBuffer: 8 * 1024 * 1024});
  assert.equal(ran.status, 0, ran.stderr || String(ran.error));
  return JSON.parse(ran.stdout);
}

test('声学样例：弱直达簇定位山脚真源，强晚到簇把默认反演推到山脊另一侧', () => {
  const {analysis} = pathCase({}, null);
  const early = analysis.events.find(event=>event.group.detections.some(d=>d.station==='direct-d'))!;
  const late = analysis.events.find(event=>event.group.detections.some(d=>d.station==='gap-c'))!;
  assert.ok(early, '应存在含 direct-d 的早段直达事件');
  assert.ok(late, '应存在含 gap-c 的强晚到回声事件');
  assert.deepEqual(early.group.detections.map(d=>d.station).sort(), ['direct-d','slope-n','slope-s']);
  assert.deepEqual(late.group.detections.map(d=>d.station).sort(), ['gap-c','slope-n','slope-s']);
  assert.equal(early.position.status, 'located');
  assert.ok(early.position.best, '早段事件应有坐标');
  assert.ok(Math.hypot(early.position.best!.x-PATH_SOURCE.x, early.position.best!.y-PATH_SOURCE.y) <= 3,
    `早段定位应贴近真源，实际 ${early.position.best!.x},${early.position.best!.y}`);
  assert.ok(late.position.best, '晚到事件应有坐标');
  assert.ok(late.position.best!.x > PATH_RIDGE, `强回声主峰应越过山脊 x=${PATH_RIDGE}，实际 x=${late.position.best!.x}`);
  const mirror = {x:2*PATH_RIDGE-PATH_SOURCE.x, y:PATH_SOURCE.y};
  assert.ok(Math.hypot(late.position.best!.x-mirror.x, late.position.best!.y-mirror.y) <= 20,
    '跨山脊解应靠近边界镜像源');
  const cAn = late.delays.find(d=>d.left==='gap-c' && d.right==='slope-n')!;
  assert.equal(cAn.status, 'measured');
  assert.ok(Math.abs(cAn.primary!.lag + 167) <= 3, `回声时差应约 -167，实际 ${cAn.primary!.lag}`);
});

test('路径复核（证据完整）核定 foot-zone 可信，台账含各站时间、跨簇争议与 gap-c 缺测段', () => {
  const {analysis, review} = pathCase({}, pathClues(PATH_RIDGE));
  assert.ok(review);
  assert.equal(review!.verdict, 'credible');
  assert.equal(review!.clues?.id, `ridge-clues-x${PATH_RIDGE}`);

  const certified = review!.regions.find(region=>region.evidenceRole==='certified-direct');
  assert.ok(certified, '应有认证的直达片区');
  assert.equal(certified!.reachable, true);
  assert.ok(certified!.zones.some(zone=>zone==='foot-zone:inside'));
  assert.ok(Math.hypot(certified!.x!-PATH_SOURCE.x, certified!.y!-PATH_SOURCE.y) <= 3);
  assert.ok(certified!.stationTimes.some(t=>t.station==='direct-d' && t.time!==null));

  const echoNaive = review!.regions.find(region=>region.eventId===
    analysis.events.find(e=>e.group.detections.some(d=>d.station==='gap-c'))!.id
    && region.model==='direct' && region.evidenceRole==='naive-primary');
  assert.ok(echoNaive);
  assert.equal(echoNaive!.reachable, false);
  assert.ok(echoNaive!.x! > PATH_RIDGE);

  const lateId = analysis.events.find(e=>e.group.detections.some(d=>d.station==='gap-c'))!.id;
  const reflected = review!.events.flatMap(e=>e.interpretations)
    .find(item=>item.eventId===lateId && item.model==='reflected' && item.reflectorId==='ridge-line')!;
  assert.ok(reflected);
  assert.equal(reflected.role, 'clue-reflected');
  assert.equal(reflected.reachable, true);
  assert.ok(Math.hypot(reflected.position.best!.x-PATH_SOURCE.x, reflected.position.best!.y-PATH_SOURCE.y) <= 10,
    `反射模型应把强晚到峰带回山脚，实际 ${reflected.position.best!.x},${reflected.position.best!.y}`);
  assert.equal(reflected.reflectorCheck?.specularAll, true);
  assert.ok(reflected.reflectorCheck?.rms !== null && reflected.reflectorCheck!.rms! <= 2);

  const cGap = review!.evidenceGaps.find(gap=>gap.station==='gap-c'
    && gap.segment.start===PATH_GAP_C.from && gap.segment.end===PATH_GAP_C.to);
  assert.ok(cGap, '应保留 gap-c 早段 null 区间的精确位置');
  assert.equal(cGap!.kind, 'null-interval');
  const earlyReview = review!.events.find(event=>event.eventId===
    analysis.events.find(e=>e.group.detections.some(d=>d.station==='direct-d'))!.id)!;
  const cStation = earlyReview.stations.find(station=>station.station==='gap-c')!;
  assert.equal(cStation.timeStatus, 'unconfirmed-gap');
  assert.equal(cStation.adoptedTime, null);
  assert.match(cStation.reason ?? '', /缺测/);

  const dispute = review!.disputedPairs.find(row=>row.pair==='slope-n/slope-s')!;
  assert.ok(dispute, 'slope 两站的早/晚两个到达簇应构成跨事件争议配对');
  assert.match(dispute.reason, /不同到达簇/);
  assert.equal(dispute.readings.length, 2);
  assert.ok(review!.events.every(event=>event.pairs.every(pair=>!pair.disputed)),
    '同一峰的近邻旁瓣/插值峰不应被误标为配对争议，争议在跨到达簇层面保留');

  assert.ok(review!.policy.length >= 4);
});

test('移动反射边界只改变反射条件解释；直达证据独立时可信片区不被推翻', () => {
  const moved = pathCase({}, pathClues(60)).review!;
  assert.equal(moved.verdict, 'credible');
  const lateEventId = moved.events.find(event=>event.pairs.some(pair=>pair.pair==='gap-c/slope-n'))!.eventId;
  const reflected = moved.events.flatMap(event=>event.interpretations)
    .find(item=>item.eventId===lateEventId && item.model==='reflected')!;
  assert.ok(reflected.position.best);
  assert.ok(reflected.position.best!.x > PATH_REACHABLE_EAST,
    `边界移到 x=60 后反射解应落到可达片区以东，实际 x=${reflected.position.best!.x}`);
  assert.equal(reflected.reachable, false);
  assert.equal(reflected.reflectorCheck?.specularAll, false, '移动后的边界应出现落在线段外的镜面点');
  const certified = moved.regions.find(region=>region.evidenceRole==='certified-direct')!;
  assert.ok(Math.hypot(certified.x!-PATH_SOURCE.x, certified.y!-PATH_SOURCE.y) <= 3);
});

test('移去最后一段独立早到证据后，原先可信片区转为待核，缺口落在 direct-d 早段', () => {
  const {analysis, review} = pathCase({gapDirect:true}, pathClues(PATH_RIDGE));
  assert.ok(review);
  assert.equal(review!.verdict, 'needs-review');
  const twoStationEvent = analysis.events.find(event=>event.group.detections.length===2
    && event.group.detections.every(d=>d.station==='slope-n' || d.station==='slope-s'))!;
  assert.ok(twoStationEvent, 'direct-d 缺测后早段簇应只剩 slope 两站');
  assert.equal(twoStationEvent.position.status, 'insufficient');
  const twoReview = review!.events.find(event=>event.eventId===twoStationEvent.id)!;
  assert.equal(twoReview.belowQuorum, true);
  assert.equal(twoReview.stations.filter(s=>s.timeStatus==='used').length, 2);
  const dGap = review!.evidenceGaps.find(gap=>gap.station==='direct-d'
    && gap.segment.start===PATH_GAP_D.from && gap.segment.end===PATH_GAP_D.to);
  assert.ok(dGap, '应定位 direct-d 被移去的早段证据区间');
  const cGap = review!.evidenceGaps.some(gap=>gap.station==='gap-c');
  assert.ok(cGap, 'gap-c 的早段缺测原因仍须保留');
  const crossRidge = review!.regions.find(region=>region.model==='direct'
    && region.x! > PATH_RIDGE && region.evidenceRole==='naive-primary');
  assert.ok(crossRidge, '跨山脊强回声片区必须保留');
  const footByClue = review!.regions.find(region=>region.model==='reflected'
    && region.reachable===true && region.evidenceRole==='clue-reflected');
  assert.ok(footByClue, '线索条件下的山脚片区也应保留为候选');
  assert.ok(review!.verdictReasons.some(reason=>reason.includes('待核')));
  const dispute = review!.disputedPairs.find(row=>row.pair==='slope-n/slope-s');
  assert.ok(dispute);
});

test('无路径线索的历史采集按原方式处理：原样例三事件全部定位，复核视图为 unconstrained', () => {
  const {timeline, profile} = field();
  const analysis = evaluate(timeline, profile);
  assert.equal(analysis.events.length, 3);
  assert.ok(analysis.events.every(event=>event.position.status==='located'));
  const review = reviewPaths(timeline, analysis, null);
  assert.equal(review.verdict, 'unconstrained');
  assert.equal(review.clues, null);
  assert.equal(review.regions.length, 3);
  const ridgeNoClues = pathCase({}, null).review!;
  assert.equal(ridgeNoClues.verdict, 'unconstrained');
  assert.ok(ridgeNoClues.events.some(event=>event.interpretations.length===1), '无线索时每个事件只有默认解释');
});

test('线索文件拒绝非法几何与错绑采集，校验错误用中文指出字段', () => {
  assert.ok(readPathClues(pathClues(PATH_RIDGE)));
  assert.throws(()=>readPathClues({
    id:'bad', reachable:[{id:'z', polygon:[{x:0,y:0},{x:1,y:0},{x:2,y:0}]}],
    reflectors:[],
  }), /面积必须非零/);
  assert.throws(()=>readPathClues({
    id:'bad', reachable:[],
    reflectors:[{id:'r', kind:'ridge', a:{x:1,y:0}, b:{x:1,y:0}}],
  }), /两端点不能重合/);
  assert.throws(()=>readPathClues({
    id:'bad', reachable:[],
    reflectors:[
      {id:'r1', kind:'ridge', a:{x:0,y:0}, b:{x:1,y:0}},
      {id:'r1', kind:'ridge', a:{x:0,y:1}, b:{x:1,y:1}},
    ],
  }), /反射边界编号重复/);
  const {timeline, analysis} = pathCase({}, null);
  assert.throws(()=>reviewPaths(timeline, analysis, {...pathClues(), capture:'another-collection'}),
    /绑定采集/);
  assert.throws(()=>reviewPaths(timeline, analysis,
    {...pathClues(), source:'a'.repeat(64)}), /采集摘要/);
});

test('峰选择重判：被强峰带偏的主时差换成较弱的直达候选后，同一网格解释回到真源', () => {
  const {timeline, profile} = pathField();
  const search = new Search(PATH_STATIONS, PATH_RATE, profile);
  const ids = PATH_STATIONS.map(station=>station.id);
  const delays: Delay[] = [];
  for (let a=0;a<ids.length;a++) {
    for (let b=a+1;b<ids.length;b++) {
      const directLag = search.expected(PATH_SOURCE, ids[a], ids[b]);
      delays.push({
        left:ids[a], right:ids[b], status:'measured', maximumLag:420,
        primary:{lag:directLag+120, score:1, coverage:1},
        alternatives:[{lag:directLag, score:.78, coverage:1}],
        ambiguity:.78, weight:.6, window:{start:2200, length:1280},
      });
    }
  }
  const defaultSolve = search.solve(delays);
  assert.ok(!(defaultSolve.status==='located' && defaultSolve.best
    && distance(defaultSolve.best, PATH_SOURCE) <= 2), '被带偏的主峰不应直接给出真源');
  const fakeAnalysis = {profile, events:[{id:'manual-choice', delays, group:{detections:[]}}]} as unknown as
    Parameters<typeof solveWithPeakChoice>[1];
  const choice = Object.fromEntries(delays.map(delay=>[delay.left+'/'+delay.right, 1]));
  const rejudged = solveWithPeakChoice(timeline, fakeAnalysis, 'manual-choice', choice);
  assert.equal(rejudged.status, 'located');
  assert.ok(rejudged.best, '重判后应有坐标');
  assert.ok(distance(rejudged.best!, PATH_SOURCE) <= 2,
    `采用较弱直达候选后应回到真源，实际 ${rejudged.best!.x},${rejudged.best!.y}`);
});

test('CLI 可复跑：paths 校验、adjudicate 基线可信、去证据后待核、analyze 仍显示跨山脊事件', t => {
  const directory = mkdtempSync(join(tmpdir(), 'forest-path-review-'));
  t.after(()=>rmSync(directory, {recursive:true, force:true}));
  const files = writePathSample(directory);
  const listed = runCli(['paths','--paths',files['paths-baseline.json']]);
  assert.equal(listed.id, `ridge-clues-x${PATH_RIDGE}`);
  assert.equal(listed.reflectors[0].id, 'ridge-line');

  const baseline = runCli(['adjudicate','--data',files['capture-ridge.json'],
    '--profile',files['profile-ridge.json'],'--paths',files['paths-baseline.json']]);
  assert.equal(baseline.verdict, 'credible');
  assert.ok(baseline.regions.length >= 3);
  assert.ok(baseline.evidenceGaps.some((g:{station:string})=>g.station==='gap-c'));

  const moved = runCli(['adjudicate','--data',files['capture-ridge.json'],
    '--profile',files['profile-ridge.json'],'--paths',files['paths-boundary-moved.json']]);
  assert.equal(moved.verdict, 'credible');

  const lost = runCli(['adjudicate','--data',files['capture-ridge-no-direct.json'],
    '--profile',files['profile-ridge.json'],'--paths',files['paths-baseline.json']]);
  assert.equal(lost.verdict, 'needs-review');
  assert.ok(lost.evidenceGaps.some((g:{station:string;segment:{start:number}})=>
    g.station==='direct-d' && g.segment.start===PATH_GAP_D.from));

  const analysis = runCli(['analyze','--data',files['capture-ridge.json'],
    '--profile',files['profile-ridge.json'],'--full']);
  const late = analysis.events.find((e:{group:{detections:{station:string}[]}})=>
    e.group.detections.some((d:{station:string})=>d.station==='gap-c'));
  assert.ok(late.position.best.x > PATH_RIDGE);
});
