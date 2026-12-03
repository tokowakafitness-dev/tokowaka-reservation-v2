#!/usr/bin/env node
// 過去の体重の取り込み（設計77）の手元の道具。CEO が使う。
//   ★表（会員ID＋体重）は公開リポジトリに置かない。作業用の置き場（scratchpad 等・リポジトリの外）だけで扱う。
//   ★ops/job.json に書くのは表のハッシュ（dh）と読み取りの鍵のハッシュ（_rk）だけ。
//
//   1. 取り込みの用意（表 TSV：会員ID<TAB>日付 YYYY-MM-DD<TAB>体重<TAB>体脂肪率(空可)<TAB>self|inbody）
//      node tools/body-import.mjs prepare <表.tsv> <作業フォルダ> [--write]
//        → <作業フォルダ>/file.json（塩つきの表）・key（読み取りの鍵）・rid を作り、ops/job.json を書く
//          --write を付けた依頼だけが本番に書ける（付けなければ dry-run だけ）
//   2. 取り消しの用意
//      node tools/body-import.mjs undo <取り込みの requestId> <作業フォルダ> [--write]
//   3. オーナーが job.json の PR をマージした後
//      node tools/body-import.mjs run <作業フォルダ>            … dry-run（入れずに結果だけ）
//      node tools/body-import.mjs run <作業フォルダ> --commit   … 書く
//   ★作業フォルダは使い終わったら消す（表と鍵が入っている）

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import { join, dirname, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EDGE_URL = process.env.EDGE_URL || 'https://tokowaka-api.tokowaka-fitness.workers.dev';   // 公開情報（liff/index.html）
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

/** TSV → 行。数字の形だけ見る（範囲・会員・重複は Worker が判定する） */
export function parseTsv(text) {
  const rows = [];
  const lines = String(text).replace(/\r/g, '').split('\n');
  lines.forEach((line, n) => {
    if (!line.trim() || line.startsWith('#')) return;
    const a = line.split('\t').map((x) => x.trim());
    if (a.length < 5) throw new Error(`${n + 1}行目：列が5つありません`);
    const num = (x) => (x === '' ? null : Number(x));
    const w = num(a[2]), f = num(a[3]);
    if (w === null || !Number.isFinite(w) || (f !== null && !Number.isFinite(f))) throw new Error(`${n + 1}行目：数字が読めません`);
    rows.push({ c: a[0], d: a[1], w, f, s: a[4] });
  });
  return rows;
}

/** 表のファイル（バイト列）を作る。塩は crypto の乱数 16バイト（総当たりで戻させない） */
export function buildFile(rows, salt = randomBytes(16).toString('hex')) {
  return Buffer.from(JSON.stringify({ v: 1, salt, rows }), 'utf8');
}
export function newKey() { return randomBytes(24).toString('hex'); }
export function newRid() {
  const t = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  return `job-${t}-${randomBytes(4).toString('hex')}`;
}
export function jobFor(op, rid, args, key) {
  return { op, requestId: rid, args: { ...args, _rk: sha256(key) } };
}

/** 作業フォルダが git の作業ツリーの中なら止める（相対パス・.. でもリポジトリに表と鍵を置かない・関門②）。
 *  いちばん近い在るフォルダで git に聞く。判定できなければ止める（出さない側） */
export function assertOutsideRepo(dir) {
  let p = resolve(dir);
  while (!existsSync(p)) { const up = dirname(p); if (up === p) break; p = up; }
  let inside;
  try {
    //   ★push の途中（pre-push）では git が GIT_DIR などを渡すので、それを外して「その場所」だけで判定する
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k)));
    inside = execFileSync('git', ['-C', p, 'rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env }).trim() === 'true';
  } catch (e) {
    if (e && e.status === 128) inside = false;   // git の外（not a git repository）
    else throw new Error('作業フォルダの場所を確かめられませんでした');
  }
  if (inside) throw new Error('作業フォルダは git の作業ツリーの外（scratchpad 等）に置く');
}

function writeJob(job) {
  writeFileSync(join(ROOT, 'ops/job.json'), JSON.stringify(job, null, 2) + '\n');
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = new Set(rest.filter((x) => x.startsWith('--')));
  const pos = rest.filter((x) => !x.startsWith('--'));
  if (cmd === 'prepare') {
    const [tsv, dir] = pos;
    if (!tsv || !dir) throw new Error('使い方：prepare <表.tsv> <作業フォルダ> [--write]');
    assertOutsideRepo(dir);
    mkdirSync(dir, { recursive: true });
    const file = buildFile(parseTsv(readFileSync(tsv, 'utf8')));
    const key = newKey(), rid = newRid();
    writeFileSync(join(dir, 'file.json'), file, { mode: 0o600 });
    writeFileSync(join(dir, 'key'), key, { mode: 0o600 });
    writeFileSync(join(dir, 'rid'), rid);
    const args = { dh: sha256(file) };
    if (flags.has('--write')) args.write = true;
    writeJob(jobFor('bodyImport', rid, args, key));
    console.log(`用意しました：bodyImport ${rid}（${flags.has('--write') ? '書ける' : 'dry-run だけ'}）。ops/job.json を PR に`);
  } else if (cmd === 'undo') {
    const [batch, dir] = pos;
    if (!/^[A-Za-z0-9_-]{24,64}$/.test(batch || '') || !dir) throw new Error('使い方：undo <取り込みの requestId> <作業フォルダ> [--write]');
    assertOutsideRepo(dir);
    mkdirSync(dir, { recursive: true });
    const key = newKey(), rid = newRid();
    writeFileSync(join(dir, 'key'), key, { mode: 0o600 });
    writeFileSync(join(dir, 'rid'), rid);
    const args = { batch };
    if (flags.has('--write')) args.write = true;
    writeJob(jobFor('bodyImportUndo', rid, args, key));
    console.log(`用意しました：bodyImportUndo ${rid}。ops/job.json を PR に`);
  } else if (cmd === 'run') {
    const [dir] = pos;
    const key = readFileSync(join(dir, 'key'), 'utf8').trim();
    const rid = readFileSync(join(dir, 'rid'), 'utf8').trim();
    const body = existsSync(join(dir, 'file.json')) ? readFileSync(join(dir, 'file.json')) : Buffer.alloc(0);
    const url = `${EDGE_URL}/jobs/${rid}/run${flags.has('--commit') ? '?commit=1' : ''}`;
    const res = await fetch(url, { method: 'POST', headers: { 'X-Job-Read-Key': key, 'Content-Type': 'application/json' }, body });
    console.log(res.status, await res.text());
  } else {
    throw new Error('使い方：prepare | undo | run（先頭のコメントを読む）');
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(String(e && e.message || e)); process.exit(1); });
}
