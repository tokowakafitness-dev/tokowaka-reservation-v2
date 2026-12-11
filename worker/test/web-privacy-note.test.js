// Web の体験予約（根の index.html）の［予約確認］のすぐ上に、プライバシーポリシーの1行とリンク（決定0258/0259・2026-12-08）
//   実行: node worker/test/web-privacy-note.test.js          ローカルの index.html
//         node worker/test/web-privacy-note.test.js --live   本番（reservation.tokowaka-gym.com）を取得して見る
//   ★ボタンとの位置を DOM で見る（文字があるかだけでは、別の場所に置いても通ってしまう）
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(join(homedir(), '.cache/claude-node/package.json'));
const { JSDOM } = require('jsdom');
const LIVE = process.argv.includes('--live');
const LIVE_URL = 'https://reservation.tokowaka-gym.com/';
const PRIVACY_URL = 'https://tokowaka-gym.com/privacy-policy.html';
const TEXT = 'ご入力いただいた情報は、プライバシーポリシーに従って取り扱います。';

let pass = 0, fail = 0;
function ok(name, cond, detail) { if (cond) pass++; else { fail++; console.log(`❌ ${name}${detail ? '\n   ' + detail : ''}`); } }

// 根の index.html と、そこから生成するモニターの予約ページ（monitor/index.html・tools/build-monitor-page.py）・トレーナーごとの予約ページ
// トレーナーごとの予約ページ（nakano 等）は index.html の写しで、生成していない＝1枚ずつ見る（2026-12-08 オーナー：入れる）
const PAGES = [['index.html', ''], ['monitor/index.html', 'monitor/'],
  ['nakano.html', 'nakano.html'], ['suzuki.html', 'suzuki.html'], ['oki.html', 'oki.html'], ['oki_anon.html', 'oki_anon.html'], ['preview.html', 'preview.html']];
for (const [file, path] of PAGES) {
  const html = LIVE
    ? execFileSync('curl', ['-fsS', LIVE_URL + path + '?v=' + Date.now()], { encoding: 'utf8', maxBuffer: 8 << 20 })
    : readFileSync(join(ROOT, file), 'utf8');
  const where = (LIVE ? '本番 ' : '') + file;
  // スクリプトは走らせない（画面の並びだけを見る）
  const doc = new JSDOM(html).window.document;

  const sbtn = doc.getElementById('sbtn');
  ok(`W0 ${where}：［予約確認］がある`, sbtn && /予約確認/.test(sbtn.textContent));
  const note = sbtn && sbtn.previousElementSibling;
  ok(`W1 ★${where}：［予約確認］のすぐ上が1行`, note && note.id === 'ppNote', note ? note.outerHTML.slice(0, 120) : 'ボタンの上に何も無い');
  ok(`W2 ${where}：文はオーナー承認のとおり`, note && note.textContent.trim() === TEXT, note && note.textContent);
  const a = note && note.querySelector('a');
  ok(`W3 ★${where}：リンク先は本番のポリシー・新しいタブ・noopener`, a && a.textContent === 'プライバシーポリシー' && a.getAttribute('href') === PRIVACY_URL && a.getAttribute('target') === '_blank' && /noopener/.test(a.getAttribute('rel') || ''), a && a.outerHTML);
  ok(`W4 ${where}：1行は1か所だけ`, doc.querySelectorAll('#ppNote').length === 1);
  ok(`W5 ${where}：同意のチェックを足していない（決定0258 Q3）`, !doc.querySelector('.fcard input[type="checkbox"]'));
  ok(`W6 ${where}：エラーの表示（#err）は1行の前のまま`, note && note.previousElementSibling && note.previousElementSibling.id === 'err');
}

console.log(`${fail ? '❌' : '✅'} Web の体験予約のプライバシーポリシーの1行（${LIVE ? '本番' : 'ローカル'}）: ${pass} passed / ${fail} failed`);
if (fail) process.exit(1);
