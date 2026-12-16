// 复核用：比较「仓库内已提交的报告」与「我在本机复跑生成的报告」的逐项差异。
// 用法：node review/round3/tools/compare-reports.mjs <提交树根> <复跑树根>
import fs from 'fs';
import path from 'path';

const A = process.argv[2] || '/workspace/cover-studio-0ue2m29z';
const B = process.argv[3] || '/tmp/cs-run';
const STAGES = ['stage01', 'stage02', 'stage03', 'stage04', 'stage05'];

const flat = (obj, prefix = '', out = {}) => {
  if (obj === null || typeof obj !== 'object') { out[prefix] = obj; return out; }
  if (Array.isArray(obj)) { obj.forEach((v, i) => flat(v, `${prefix}[${i}]`, out)); return out; }
  for (const [k, v] of Object.entries(obj)) flat(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
};

for (const s of STAGES) {
  const pa = path.join(A, 'exports', s, 'report.json');
  const pb = path.join(B, 'exports', s, 'report.json');
  if (!fs.existsSync(pa) || !fs.existsSync(pb)) { console.log(`${s}: 缺少一侧报告（A=${fs.existsSync(pa)} B=${fs.existsSync(pb)}）`); continue; }
  const a = JSON.parse(fs.readFileSync(pa, 'utf8'));
  const b = JSON.parse(fs.readFileSync(pb, 'utf8'));
  const an = a.results.map((r) => r.name), bn = b.results.map((r) => r.name);
  const onlyA = an.filter((n) => !bn.includes(n)), onlyB = bn.filter((n) => !an.includes(n));
  const failA = a.results.filter((r) => r.ok === false).map((r) => r.name);
  const failB = b.results.filter((r) => r.ok === false).map((r) => r.name);

  console.log(`\n### ${s}`);
  console.log(`  提交报告 ${an.length} 项 / 我复跑 ${bn.length} 项；提交失败 ${failA.length} 项 / 复跑失败 ${failB.length} 项`);
  if (onlyA.length) console.log('  仅在提交报告中：' + onlyA.join(' | '));
  if (onlyB.length) console.log('  仅在复跑报告中：' + onlyB.join(' | '));
  if (failB.length) console.log('  复跑失败项：' + failB.join(' | '));

  // 同名断言在两次运行中的 ok 是否一致
  const mapA = new Map(a.results.map((r) => [r.name, r.ok])), mapB = new Map(b.results.map((r) => [r.name, r.ok]));
  const flipped = [...mapA.keys()].filter((n) => mapB.has(n) && mapA.get(n) !== mapB.get(n));
  if (flipped.length) console.log('  结论翻转：' + flipped.join(' | '));

  // 关键数值（evidence）对比：只列两边都有但值不同的标量
  const ea = flat(a.evidence || {}), eb = flat(b.evidence || {});
  const numericDiffs = Object.keys(ea).filter((k) => typeof ea[k] === 'number' && typeof eb[k] === 'number' && ea[k] !== eb[k]);
  console.log(`  evidence 数值项 ${Object.keys(ea).filter((k) => typeof ea[k] === 'number').length} 个，不一致 ${numericDiffs.length} 个`);
  for (const k of numericDiffs.slice(0, 12)) console.log(`    ${k}: 提交 ${ea[k]} → 复跑 ${eb[k]}`);
}
