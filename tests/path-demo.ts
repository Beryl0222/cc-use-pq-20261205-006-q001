/**
 * 路径线索复核——可复跑声学样例演示。
 *
 * 运行：npm run demo:paths
 * （先 tsc 构建，再执行本脚本；样例与各阶段 JSON 写入 survey-output/path-review-demo/）
 *
 * 演示链路（全部使用项目真实算子：检测→关联→互相关峰→TDOA 网格反演→路径复核）：
 *   0. 历史采集（原 fixture，无路径线索）按原方式 analyze，3 个晨鸣段全部定位；
 *   1. 新样例朴素 analyze：两站强晚到的回声簇把位置推到山脊另一侧；
 *   2. 提供本次采集的可达片区与可能反射边界，adjudicate 给出台账/争议/缺口与裁定：
 *      弱早峰在 direct-d 独立直达证据支持下重新判定，山脚片区 credible；
 *   3. 移动一处反射边界（x 72→60）：直达证据不变，可信片区不被推翻，反射解释随之偏移/失配；
 *   4. 移去最后一段独立早到证据（direct-d 早段置 null）：山脚片区失去直达认证，
 *      跨山脊强回声区与山脚弱早到区并存 → needs-review（待核）；
 *   5. 不带路径线索复核新样例：按历史原方式输出 unconstrained 台账，不做线索裁定。
 *
 * 任一关键转换不符合预期时脚本以非零码退出。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveInputs } from './fixture.js';
import { PATH_GAP_C, PATH_GAP_D, PATH_RIDGE, PATH_SOURCE, writePathSample } from './path-fixture.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const runDir = join(root, 'survey-output', 'path-review-demo');
mkdirSync(runDir, {recursive:true, mode:0o700});

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function cliJson(args: string[], label: string): any {
  const ran = spawnSync(process.execPath, [cli, ...args], {encoding:'utf8', timeout:60000,
    maxBuffer: 16 * 1024 * 1024});
  if (ran.status !== 0) {
    console.error(`\n[CLI 失败] ${label}\n${ran.stderr}`);
    process.exit(1);
  }
  return JSON.parse(ran.stdout);
}

function saveJson(name: string, value: unknown) {
  const file = join(runDir, name);
  writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
}

let failures = 0;
function check(condition: boolean, message: string) {
  if (condition) {
    console.log(`  ✅ ${message}`);
  } else {
    failures++;
    console.log(`  ❌ ${message}`);
  }
}

function bar(title: string) {
  console.log('\n' + '='.repeat(78));
  console.log(title);
  console.log('='.repeat(78));
}

function printReviewSummary(review: any) {
  console.log(`  裁定：${review.verdict}（线索：${review.clues ? review.clues.id : '无'}）`);
  for (const reason of review.verdictReasons as string[]) console.log(`  · ${reason}`);
  console.log('  候选片区：');
  for (const region of review.regions as any[]) {
    const pos = region.x === null ? '无坐标' : `(${region.x.toFixed(1)}, ${region.y.toFixed(1)})m`;
    const zone = (region.zones as string[]).join(';') || '—';
    console.log(`    [${region.id}] ${region.evidenceRole.padEnd(18)} ${region.model.padEnd(8)} `
      + `${pos.padEnd(16)} ${region.status.padEnd(12)} 可达=${String(region.reachable).padEnd(5)} 片区=[${zone}] ${region.label}`);
  }
}

bar('准备：生成可复跑声学样例与路径线索文件');
const sampleFiles = writePathSample(runDir);
saveInputs(runDir);
const historicalCapture = join(runDir, 'capture.json');
const historicalProfile = join(runDir, 'profile.json');
console.log(`  运行目录：${runDir}`);
console.log('  样例文件：capture-ridge.json（完整证据）、capture-ridge-no-direct.json（移除 direct-d 早段）');
console.log('            profile-ridge.json、paths-baseline.json（山脊 x=72 + foot-zone）、paths-boundary-moved.json（x=60）');
console.log(`  历史样例：${historicalCapture}（原 fixture，3 段已知晨鸣，无路径线索）`);

bar('阶段 0｜历史无路径线索采集：按原方式 analyze（不施加任何线索约束）');
const historical = cliJson(['analyze','--data',historicalCapture,'--profile',historicalProfile,'--full'],
  'historical analyze');
console.log(`  事件数=${historical.events.length}，状态=${historical.events.map((e:any)=>e.position.status).join(',')}`);
check(historical.events.length === 3, '历史样例仍生成 3 个晨鸣候选');
check(historical.events.every((e:any)=>e.position.status==='located'), '历史样例 3 个事件仍全部 located（原处理方式不变）');
const historicalReview = cliJson(['adjudicate','--data',historicalCapture,'--profile',historicalProfile],
  'historical adjudicate without paths');
check(historicalReview.verdict === 'unconstrained', '无线索复核返回 unconstrained，只整理台账不裁定片区');
saveJson('review-historical-no-clues.json', historicalReview);

bar('阶段 1｜本次山脚阵列朴素 analyze：每对取最高分相关峰');
const naive = cliJson(['analyze','--data',sampleFiles['capture-ridge.json'],
  '--profile',sampleFiles['profile-ridge.json'],'--full'], 'ridge analyze');
saveJson('analyze-ridge-full.json', naive);
for (const event of naive.events as any[]) {
  const stations = event.group.detections.map((d:any)=>`${d.station}@${d.peak}`).join(', ');
  const best = event.position.best
    ? `(${event.position.best.x.toFixed(1)}, ${event.position.best.y.toFixed(1)}) rms=${event.position.best.rms.toFixed(2)}`
    : '无坐标';
  console.log(`  事件 ${event.id} [${event.position.status}] 成员峰: ${stations}`);
  console.log(`    默认主峰定位：${best}`);
}
const earlyEvent = naive.events.find((e:any)=>e.group.detections.some((d:any)=>d.station==='direct-d'));
const lateEvent = naive.events.find((e:any)=>e.group.detections.some((d:any)=>d.station==='gap-c'));
check(Boolean(earlyEvent), '存在弱早到+干净直达的早段事件（direct-d/slope-n/slope-s）');
check(Boolean(lateEvent), '存在两站强晚到+gap-c 回声的晚段事件（gap-c/slope-n/slope-s）');
check(earlyEvent.position.status==='located'
  && Math.hypot(earlyEvent.position.best.x-PATH_SOURCE.x, earlyEvent.position.best.y-PATH_SOURCE.y) <= 3,
  `弱早峰簇在独立直达支持下回到真源 (${PATH_SOURCE.x},${PATH_SOURCE.y}) 附近`);
check(lateEvent.position.best.x > PATH_RIDGE,
  `强晚到峰的默认定位 x=${lateEvent.position.best.x.toFixed(1)} 越过山脊 x=${PATH_RIDGE}（回声把位置推到山脊另一侧）`);
const pathsSummary = cliJson(['paths','--paths',sampleFiles['paths-baseline.json']], 'paths summary');
console.log(`  线索校验通过：${pathsSummary.id}；可达片区 ${pathsSummary.reachable.map((z:any)=>z.id).join(',')}；`
  + `反射边界 ${pathsSummary.reflectors.map((r:any)=>`${r.id} (${r.a.x},${r.a.y})–(${r.b.x},${r.b.y})`).join(',')}`);

bar('阶段 2｜复核员用可达片区与反射边界核定时差（基线边界 x=72，证据完整）');
const baseline = cliJson(['adjudicate','--data',sampleFiles['capture-ridge.json'],
  '--profile',sampleFiles['profile-ridge.json'],'--paths',sampleFiles['paths-baseline.json']],
  'adjudicate baseline');
saveJson('review-baseline.json', baseline);
printReviewSummary(baseline);
check(baseline.verdict === 'credible', '完整证据 + 基线路径线索下裁定 credible（山脚片区可信）');

console.log('\n  复核视图——真正采用的各站时间（公共采样）与配对峰：');
for (const eventReview of baseline.events as any[]) {
  console.log(`  事件 ${eventReview.eventId}（簇 ${eventReview.groupStart}–${eventReview.groupEnd}）`);
  for (const station of eventReview.stations as any[]) {
    const time = station.adoptedTime === null ? '未采用' : `采用峰 @${station.adoptedTime}`;
    const energy = station.peakEnergy===null ? '' : `，峰带能量 ${Number(station.peakEnergy).toExponential(2)}`;
    console.log(`    - ${station.station.padEnd(10)} ${station.timeStatus.padEnd(16)} ${time}${energy}${station.reason ? `；${station.reason}` : ''}`);
  }
  for (const pair of eventReview.pairs as any[]) {
    const peaks = pair.peaks.map((p:any)=>`${p.lag.toFixed(1)}${p.rank==='primary'?'*':''}/s${p.score.toFixed(2)}`).join('  ');
    console.log(`    · 配对 ${pair.pair.padEnd(20)} ${pair.status.padEnd(9)} 采用 lag=${pair.adoptedLag===null?'无':Number(pair.adoptedLag).toFixed(1)} 峰[lag/score]: ${peaks}`);
    if (pair.disputeReason) console.log(`      ⚠ 争议：${pair.disputeReason}`);
  }
  for (const gap of eventReview.evidenceGaps as any[]) {
    console.log(`    ✂ 证据不足段：${gap.station} [${gap.segment.start}, ${gap.segment.end}) ${gap.kind}（缺 ${gap.missingSamples} 采样）——${gap.reason}`);
  }
}
console.log('  跨事件争议配对：');
for (const dispute of baseline.disputedPairs as any[]) {
  console.log(`    ⚠ ${dispute.pair}：${dispute.reason}`);
}
check(baseline.evidenceGaps.some((g:any)=>g.station==='gap-c'
  && g.segment.start===PATH_GAP_C.from && g.segment.end===PATH_GAP_C.to),
  `gap-c 早段缺测 [${PATH_GAP_C.from}, ${PATH_GAP_C.to}) 的原因被保留，未被其他站补峰`);
check(baseline.disputedPairs.some((d:any)=>d.pair==='slope-n/slope-s'),
  'slope-n/slope-s 的早弱/晚强两个到达簇被列为尚有争议的配对');
const baselineRefl = baseline.events.flatMap((e:any)=>e.interpretations)
  .find((i:any)=>i.model==='reflected' && i.eventId===lateEvent.id);
check(baselineRefl.reachable===true && Math.hypot(baselineRefl.position.best.x-PATH_SOURCE.x,
  baselineRefl.position.best.y-PATH_SOURCE.y) <= 10 && baselineRefl.reflectorCheck.specularAll,
  '强晚到时差经 x=72 反射模型用同一套网格解释回到 foot-zone 真源附近（回声与直达收敛）');

bar('阶段 3｜移动一处反射边界（ridge-line x=72 → x=60，同一录音不变）');
const moved = cliJson(['adjudicate','--data',sampleFiles['capture-ridge.json'],
  '--profile',sampleFiles['profile-ridge.json'],'--paths',sampleFiles['paths-boundary-moved.json']],
  'adjudicate moved boundary');
saveJson('review-boundary-moved.json', moved);
printReviewSummary(moved);
const movedRefl = moved.events.flatMap((e:any)=>e.interpretations)
  .find((i:any)=>i.model==='reflected' && i.eventId===lateEvent.id);
console.log(`  移动边界后回声反射解：(${movedRefl.position.best.x.toFixed(1)}, ${movedRefl.position.best.y.toFixed(1)})，`
  + `镜面全部闭合=${movedRefl.reflectorCheck.specularAll}，可达=${movedRefl.reachable}`);
check(moved.verdict==='credible', '边界移动后，独立直达证据仍支撑 foot-zone，裁定保持 credible');
check(movedRefl.position.best.x > 52 || movedRefl.reflectorCheck.specularAll===false,
  '移动后的边界不能把强回声完整闭合回原可达片区（线索只约束解释范围，不改实测时差）');

bar('阶段 4｜移去最后一段独立的早到证据（direct-d 早段置 null）');
const lost = cliJson(['adjudicate','--data',sampleFiles['capture-ridge-no-direct.json'],
  '--profile',sampleFiles['profile-ridge.json'],'--paths',sampleFiles['paths-baseline.json']],
  'adjudicate evidence removed');
saveJson('review-evidence-lost.json', lost);
printReviewSummary(lost);
for (const gap of lost.evidenceGaps as any[]) {
  console.log(`  ✂ 证据不足段：${gap.station} [${gap.segment.start}, ${gap.segment.end}) 缺 ${gap.missingSamples} 采样`);
}
check(lost.verdict==='needs-review', '最后独立早到证据消失后，原先可信片区转为 needs-review（待核）');
check(lost.evidenceGaps.some((g:any)=>g.station==='direct-d'
  && g.segment.start===PATH_GAP_D.from && g.segment.end===PATH_GAP_D.to),
  `direct-d 被移去的早段 [${PATH_GAP_D.from}, ${PATH_GAP_D.to}) 被精确记录`);
check(lost.regions.some((r:any)=>r.model==='direct' && r.x>PATH_RIDGE && r.evidenceRole==='naive-primary'),
  '跨山脊强回声片区仍作为候选保留');
check(lost.regions.some((r:any)=>r.model==='reflected' && r.reachable===true),
  '山脚片区以线索条件反射解释 + 弱早对的形式保留，不被静默删除');
check(lost.verdictReasons.some((r:string)=>r.includes('待核')), '裁定理由明确写出保持待核的依据');

bar('阶段 5｜同一新样例不给路径线索：按历史采集的原方式处理');
const noClues = cliJson(['adjudicate','--data',sampleFiles['capture-ridge.json'],
  '--profile',sampleFiles['profile-ridge.json']], 'adjudicate no clues');
saveJson('review-ridge-no-clues.json', noClues);
check(noClues.verdict==='unconstrained', '无路径线索时裁定 unconstrained，不替复核员引入地形约束');
console.log('  纪律声明：');
for (const rule of noClues.policy as string[]) console.log(`    · ${rule}`);

bar('复跑命令（可在本目录手动执行，输出 JSON 已保存到运行目录）');
console.log(`  node dist/src/cli.js analyze --data ${sampleFiles['capture-ridge.json']} --profile ${sampleFiles['profile-ridge.json']} --full`);
console.log(`  node dist/src/cli.js adjudicate --data ${sampleFiles['capture-ridge.json']} --profile ${sampleFiles['profile-ridge.json']} --paths ${sampleFiles['paths-baseline.json']}`);
console.log(`  node dist/src/cli.js adjudicate --data ${sampleFiles['capture-ridge-no-direct.json']} --profile ${sampleFiles['profile-ridge.json']} --paths ${sampleFiles['paths-baseline.json']}`);

console.log('\n' + '-'.repeat(78));
if (failures===0) {
  console.log('演示完成：全部关键转换符合预期。');
  console.log('结论：响亮回声的单峰时差可把位置推到山脊另一侧；路径线索与多峰台账让复核员');
  console.log('在独立早到证据充分时把弱早峰重新判回山脚片区；边界移动只改变线索条件解释，');
  console.log('而最后一段独立早到证据移除后，两个片区并存，必须保持待核。无线索的历史采集照常处理。');
  process.exit(0);
} else {
  console.log(`演示完成但有 ${failures} 项检查未通过。`);
  process.exit(1);
}
