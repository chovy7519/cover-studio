// 第三轮复核：证据清单 / 交付物落地情况 / 工程 JSON 一致性 / 导出哈希复算。
// 用法：node review/round3/tools/verify-artifacts.mjs [共享目录]
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const D = process.argv[2] || '/trae/shared/agv2_82757ae1476fcf906605402a65177280b96859c0/cover-studio-review';
const STAGES = ['stage01', 'stage02', 'stage03', 'stage04', 'stage05'];
const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(f)).digest('hex');
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const pngSize = (f) => { const b = fs.readFileSync(f); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

console.log('== 各阶段报告规模与记录字段 ==');
let total = 0;
for (const s of STAGES) {
  const j = JSON.parse(fs.readFileSync(path.join(D, s, 'report.json'), 'utf8'));
  const n = j.results.length, ok = j.results.filter((r) => r.ok === true).length;
  const detail = j.results.filter((r) => typeof r.detail === 'string' && r.detail.trim()).length;
  const seeds = (JSON.stringify(j).match(/"(seed|seeds)"|种子/g) || []).length;
  total += n;
  console.log(`${s}: ${n} 项 / ok=${ok} / 非空 detail=${detail} / environment=${j.environment ? JSON.stringify(j.environment).slice(0, 120) : '缺失'} / viewport=${j.viewport || '无'} / 种子记录=${seeds}`);
}
console.log(`合计 ${total} 项`);

console.log('\n== 交付物落地（report.deliverables vs 磁盘）==');
for (const s of STAGES) {
  const dir = path.join(D, s);
  const files = fs.readdirSync(dir).filter((f) => f !== 'report.json');
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
  if (!j.deliverables) { console.log(`${s}: 报告无 deliverables 字段，磁盘 ${files.length} 个文件`); continue; }
  const names = j.deliverables.map((d) => (typeof d === 'string' ? d : d.file || d.path || d.name));
  const miss = names.filter((n) => !fs.existsSync(path.join(dir, n)) && !fs.existsSync(path.join(D, n)));
  console.log(`${s}: 声明 ${names.length} 项，磁盘 ${files.length} 个，缺失 ${miss.length} 项`);
  if (miss.length) console.log('  缺失：' + miss.join(' | '));
}

console.log('\n== 证据 PNG 实测尺寸 ==');
for (const s of STAGES) {
  const dir = path.join(D, s);
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort()) {
    const p = path.join(dir, f), sz = pngSize(p);
    const same = filesSame(p, dir);
    console.log(`${s}/${f} ${sz.w}x${sz.h} ${(fs.statSync(p).size / 1024).toFixed(0)}KB md5=${md5(p).slice(0, 12)}${same.length ? ' 与 ' + same.join(',') + ' 字节完全相同' : ''}`);
  }
}
function filesSame(p, dir) {
  const h = md5(p);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.png') && f !== path.basename(p) && md5(path.join(dir, f)) === h);
}

console.log('\n== 导出哈希复算（stage01 xhsTriptych exportHash=889c818f79d5）==');
const xf = path.join(D, 'stage01', 'xhsTriptych-重开.png');
console.log(`md5=${md5(xf).slice(0, 12)} sha256=${sha256(xf).slice(0, 12)}`);

console.log('\n== 工程 JSON 一致性 ==');
for (const f of ['stage04/极光3x4-选中稿-工程.json', 'stage04/滑翔3x4-选中稿-工程.json', 'stage04/滑翔9x16-选中稿-工程.json', 'stage04/保龄16x9-无日期-选中稿-工程.json', 'stage05/A稿-工程.json']) {
  const j = JSON.parse(fs.readFileSync(path.join(D, f), 'utf8'));
  const aspects = Object.entries(j.aspects).map(([k, v]) => {
    const d = v.design;
    return `${k} ${v.width}x${v.height} 图层${v.layers.length} design=${d ? `${d.inputVersion}/${d.seed}/${d.layoutKey}` : '无'} 带maskId图层=${v.layers.filter((l) => l.maskId).length}`;
  });
  console.log(`${f}\n  格式 ${j.format} v${j.formatVersion} revision ${j.revision} 素材 ${j.assets.length} masks ${(j.masks || []).length}\n  ${aspects.join('\n  ')}`);
}
