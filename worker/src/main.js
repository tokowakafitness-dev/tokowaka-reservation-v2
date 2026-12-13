// Cloudflare の入口（wrangler.toml の main）。★Cloudflare の上だけで読まれる（node の検査は src/index.js を直接読む）
//   index.js に `import ... from 'cloudflare:workers'` を足すと、node で index.js を読む既存の検査が全部落ちるため、入口をこの薄いファイルに分けた
//   （会社の設計 mgmt-dashboard/DESIGN.md §3-2-1・決定0291）
//   - default：index.js の fetch・scheduled をそのまま渡す（振る舞いを変えない）
//   - MgmtExport：経営ダッシュボードの集計の口（RPC）。同じアカウントの別の Worker が Service Binding（entrypoint = "MgmtExport"）で呼ぶ
//     ★スイッチ MGMT_EXPORT・鍵 MGMT_EXPORT_KEY は RPC でも見る（routes/mgmt-export.js）。想定外の例外は中で捕まえて {ok:false, reason:'internal'}
import { WorkerEntrypoint } from 'cloudflare:workers';
import worker from './index.js';
import { mgmtExport } from './routes/mgmt-export.js';

export default worker;

export class MgmtExport extends WorkerEntrypoint {
  async exportCounts(args) { return mgmtExport(this.env, args, { via: 'rpc' }); }
}
