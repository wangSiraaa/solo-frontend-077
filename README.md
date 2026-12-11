# 公交调度墙 · 多线路班次甘特与车次临调端

一套**单机跑通、零运行时第三方依赖**的城市公交指挥系统：

- **调度墙**：数十条主干/环线/支线、数百趟全天高密班次，在服务起盘时由**可控种子**确定性铺就；
  支持超宽拼接屏（3440）、常规横屏（1920）、笔记本（1366）、走廊竖屏（768）、手机竖屏（390）自由切换，
  任何视口下**折栏规整、无横向溢出、班次条零互相叠压、切换瞬间几何零回归跳动**。
- **车次临调端**：点选车次即消费「所选车次 + 排班版本号」，单次聚合查询**道路交通管制状态**与**机动运力余数**；
  管制挂起或运力归零即刻拦截，路况畅通且有机动车的南环环线照旧开单；
  单线路排班修订后可签新版本临调单，**过往单据仅追加、SHA-256 哈希链封存、不可改删、可溯验真**。
- **三条检视线全部自动化验收**（见文末实测）：① 旧系统定宽+读写交错重演叠压/乱跳 → 优化后全档零重叠、往返 0px；
  ② 临调端 33 项 API + 10 项浏览器 UI 场景（迭代/旧快照/管制/运力/封存）；
  ③ 首屏仅概览表 **20.99 KiB ≤ 123 KiB**、甘特包 46.5 KiB 懒载、8 趟回收堆净增 ≈0.2–0.4 MiB < 12 MiB、切屏重排 P90 ≈ 10–12ms < 20ms。

> 源码库只保存源代码与配置清单：`src/ server/ scripts/ test/ config/ package.json package-lock.json`；
> `node_modules/`、本地浏览器工具 `.tools/`、运行产物 `runtime/` 均在 `.gitignore` 中。

---

## 一、快速开始（Node.js ≥ 20）

```bash
# 无需 npm install 即可运行服务（服务端与前端均为原生 ESM，零运行时依赖）
npm start            # 等价 node server/server.js，默认配置 config/dispatch.config.json
# 打开
#   线路概览（首屏）  http://localhost:8080/
#   调度墙（甘特）    http://localhost:8080/wall.html
```

可选参数 / 环境变量：

```bash
node server/server.js \
  --config config/dispatch.config.json \   # 配置清单（种子、规模、特殊线路状态、视口、阈值）
  --port 8080 \                             # 也可用 PORT=xxxx
  --data-dir runtime                        # 封存账本目录（orders.jsonl，自动创建）
```

- 想复现验收专用的小而全数据集（28 线 / 789 趟，含四条状态特殊线路）：
  `node server/server.js --config config/verify.config.json --port 8099 --data-dir /tmp/bus-verify`
- 同一 `seed` 重跑必然铺出同一版排班（`src/shared/prng.js` 的 FNV-1a + mulberry32）。
- 种子也可直接改 `config/*.json` 的 `"seed"`；配置即清单，线路名池、配色、高峰窗口、间隔区间、
  管制/运力初始状态、验收阈值都在清单里声明。

### 验收命令

```bash
npm test                 # 9 个 node:test 单元/领域测试（种子、零重叠几何、修订不可变、哈希链篡改发现）
npm run verify:api       # 检视线二·API 全场景（自启独立服务 + 临时账本），33 项断言
npm run verify:budget    # 检视线三·首屏体积/懒载分包（静态模块图 + 浏览器 Resource Timing），7 项
npm run verify:layout    # 检视线一·三模式×五视口 + CLS + P90 + 八循环堆测，23 项
npm run verify:ui        # 检视线二·真实浏览器点选开单/拦截/修订/封存，10 项
npm run verify           # 一键顺序执行以上全部，汇总 runtime/verification-report.json
```

浏览器验收依赖 Playwright（已在 `devDependencies`）与一个 Chromium：脚本自动按
`$CHROME_EXECUTABLE` → 工作区 `.tools/chrome-wrapper.sh`（本机 arm64 离线依赖解包版）→
Playwright 缓存 → 系统 Chromium 顺序发现；找不到浏览器时浏览器类脚本输出 `SKIPPED` 并以 0 退出，
API/单测/静态体积审计不受影响。本环境已用 arm64 Chromium 131 + 文泉驿微米黑完成实测，
截图与 JSON 报告在 `runtime/shots/`、`runtime/reports/`（运行产物，不入库）。

---

## 二、目录结构

```
config/
  dispatch.config.json      # 演示配置：34 线 / 959 趟，种子 20261211
  verify.config.json        # 验收配置：28 线 / 789 趟 + 南环/管制/运力清零/运力1 四条确定性线路
src/shared/                 # 浏览器与 Node 同构内核（无 DOM/Node 依赖，可单测）
  prng.js                   #   可控种子（hashSeed / mulberry32 / 区间整数）
  schedule-model.js         #   铺表、全天班次生成、单线路修订（不可变新版本 + 旧快照）
  layout.js                 #   贪心区间着色 packLanes、像素几何、重叠审计纯函数
  format.js                 #   HH:MM（1440→24:00）、百分位、字节格式
src/web/                    # 静态站点（服务直接托管源码，无构建步骤）
  index.html                # 首屏：仅线路概览表
  assets/app.css            # 设计令牌 + 概览表/响应式卡片流
  assets/overview.js        # 首屏入口：/api/overview 渲染表、搜索、时钟、进墙
  assets/api.js              # fetch 封装与 HTML 转义
  wall.html                 # 调度墙外壳（顶栏/模式切换/警告条/滚动区）
  wall/wall-entry.js        # 墙入口：拉配置与排班，动态 import 甘特包，接线临调端
  wall/gantt.js             # ★甘特排布包（懒载）：grid / dynamic / legacy 三引擎 + 性能探针
  wall/gantt.css            # 墙样式 + 容器查询折栏断点
  wall/adjust.js            # ★车次临调端（首次点选才动态 import）
  wall/adjust.css           # 临调抽屉样式
server/
  server.js                 # 零依赖 HTTP：静态托管 + /api 路由 + 闸门复核
  order-ledger.js           # 仅追加 JSONL + 逐条 SHA-256 哈希链封存账本
scripts/
  lib/server.mjs            # 验收公共：随机端口起服务、临时数据目录、报告落盘
  lib/browser.mjs           # 浏览器发现/启动/CLS 采集
  verify-adjust-api.mjs     # 检视线二（API，33 断言）
  verify-adjust-ui.mjs      # 检视线二（Playwright UI，10 断言）
  check-budget.mjs          # 检视线三（体积/懒载，7 断言）
  verify-layout.mjs         # 检视线一（布局/CLS/P90/堆，23 断言）
  verify-all.mjs            # 总编排 + runtime/verification-report.json
test/model.test.js          # 9 个单元测试
```

---

## 三、调度墙：两条均守住零重叠底线的折栏/防撞路径

墙的统一几何约定：时间轴为 05:00–24:00（1140 分钟），每条线路一个两行两列网格
（`--label-w` 线路标签列 + `minmax(0,1fr)` 时间列），时间轴行与所有线路行共用同一列模板，
因此标签与刻度严格对齐，且第二列永远不可能把页面撑宽。

### 路径 A —— 声明式容器查询 + 预设网格轨道（默认 `grid`，最稳首帧）

- 每条轨道是一个 CSS Grid：`grid-template-columns: repeat(1140, minmax(0,1fr))`（1 分钟一条预设轨道），
  班次按 `grid-column: 起分钟+1 / 止分钟+1` 精确落位（跨零点收班车在轴端钳制）。
- 高峰同线密集插班的时间区间互相重叠时，**不写任何碰撞 JS**：班次只声明列位置、不声明行，
  由 Grid 自动放置算法把冲突项推入后续隐式行，`grid-auto-rows: 20px; row-gap: 3px`
  **自动撑高轨道行距留白防撞**——网格项在布局上不可能同格叠压。
- 折栏只靠 `@container wall (max-width: …)` 断点（1560/1200/1024/760/430）调整标签列宽、
  字号、刻度密度、控件形态；窄屏班次标签隐藏、小时刻度按 2h/3h 收敛，顶栏控件转图标。
- 窗口伸缩时 **JS 几何重算为零**，全部由浏览器单趟布局完成；`scrollbar-gutter: stable`
  常驻滚动条槽，避免滚动条出现/消失造成整墙横跳。
- 取舍：脚本最轻、首帧最稳；代价是自动排布可能留下空洞、且窄屏轨道行数增多，
  同屏可见线路密度低于路径 B。

### 路径 B —— 单帧尺寸观察器 + 集中测算动态泳道（`dynamic`，最紧凑）

- 挂载时对 `#axis-track` 挂**单个 ResizeObserver**；回调只做合并标记，
  在一个 `requestAnimationFrame` 内集中读取一次轨道可用宽度（所有轨道同宽），
  用 `computePixelGeometry` 做**贪心区间着色**（最小泳道数）并一次性算出全部班次的
  `{x,y,w,h}`，随后在同一同步循环里批量写样式，末尾只做一次 `getBoundingClientRect()` 强制刷新计耗。
- 宽高全部像素精确、行高紧凑，紧贴真实班次密度；实测 789 条班次、33 次切屏采样
  **P90 ≈ 10–12ms、max ≈ 11–13ms（阈值 20ms）**。
- 尺寸变化驱动的样本单独记入 `metrics.resizeSamples` 供 P90 验收；
  模式切换/销毁时 `disconnect()` 并取消未决帧，无观察器泄漏。
- 取舍：增加 RO 调度与批量几何更新成本，但在本规模（≤1000 条）下远低于预算，
  换来最高同屏密度与精准防撞。

### 对照 —— 旧系统重演（`legacy`，仅验收/演示用）

忠实复刻题目描述的旧实现缺陷：列宽写死 `3px/分`（画布固定 3420px），
resize 时在每条班次循环里 **读 `getBoundingClientRect()/offsetHeight` → 写 `left/width/top`**
交错强排；“临场补救”用当前视口反推的尺度写 `left`，却仍用写死列宽写 `width`。
实测在 390px 竖屏：**2834 对叠压、横向溢出 3181px、789 条班次往返 1920 后最大位移 1598px（均值 725px，全部不可还原）**；
768px 下 1366 对叠压 / 2810px 溢出；其交错重排 P90 ≈ 40–47ms。
而两条优化路径在相同五档视口下重叠恒为 0、溢出恒为 0、1920 往返几何回归 **maxΔ = 0px**、settle 后迟到 CLS = 0。

> 验收脚本对每个视口都用真实 `DOMRect` 两两相交审计（容差 0.5px）、
> 审计文档与滚动容器 `scrollWidth-clientWidth`、班次是否出色块，并保存截图于 `runtime/shots/`。

---

## 四、车次临调端：闸门、版本与封存

### 交互链路

1. 首屏 `/` 只加载概览表（`/api/overview`，含每线班次/管制/运力摘要）；
   点线路或「进入调度墙」导航到 `/wall.html`，墙入口才 `await import('./wall/gantt.js')`
   加载 46.5 KiB 甘特包（CSS 随墙页）；**首次点选班次**才 `await import('./adjust.js')`
   加载 23.1 KiB 临调包与样式。
2. 点班次色块（或窄屏线路标签展开的车次清单）打开右侧抽屉，携带
   `{ tripId, version: 墙当前排班版本 }` 调用
   `GET /api/adjust/eligibility?tripId=…&version=…`，一次返回：
   - `trafficControl`：`CLEAR` 或 `CONTROLLED{reason,segment,updatedAt}`；
   - `capacity`：`spareTotal / spareRemaining / consumed`（已签临调单每单占用 1 个机动运力）；
   - `fresh` 与 `blockers[]`（`SCHEDULE_STALE / TRAFFIC_CONTROL / CAPACITY_ZERO / TRIP_NOT_FOUND`）；
   - `eligible`。
3. 任一闸门关闭：红色阻断卡 + 表单全部禁用 + 提交按钮显示「闸门未通过，禁止开单」；
   即使绕过 UI 直接 POST，服务端也会**重新独立复核**并返回 422，且不落账。
4. 通过后填写类型（提前/延后/绕行/加派）、新时刻、原因、调度员，`POST /api/adjustments`
   由服务端校验字段、版本、车次存在性与两道闸门，生成单号 `ADJ-yyyyMMdd-####` 与哈希链记录，
   201 返回；抽屉刷新闸门余数与本线路存档。
5. 抽屉内「模拟排班修订」（二次点击确认）调用 `POST /api/schedule/revise {routeId}`：
   仅用带新 rev 的种子盐重建该线路、全局版本 +1、旧排班对象进入不可变快照表；
   墙自动 `refresh` 到新版本并提示重新选车。

### 版本与旧快照滞后消费

- 服务端内存保留每个版本的完整排班快照（`GET /api/schedule?version=N`、`/api/schedule/versions`）。
- 开单时 `body.version !== current.version` → **409 `SCHEDULE_STALE`**（带 currentVersion 与提示），
  不写账本；抽屉把该错误渲染为「旧快照滞后消费被拦截 + 刷新最新排班」。
- 验收脚本完整重演：v1 南环开单 → 修订南环到 v2 → 持 v1 旧 `tripId/version` 提交被 409 且单据数不变
  → 拉 v2 快照对新车次签 v2 单成功 → 原 v1 单据的版本/原因/哈希原样可查。

### 封存可溯

- 账本文件 `<data-dir>/orders.jsonl` 仅追加；每条记录含 `seq / id / scheduleVersion / routeRev /
  业务字段 / prevHash / hash`，
  `hash = SHA-256(稳定序列化(除 hash 外的记录, 含 prevHash))`，创世 `prevHash = 0×64`。
- `GET /api/adjustments`（可按 routeId 过滤，最新在前）、`GET /api/adjustments/:id`、
  `GET /api/adjustments/verify` 可只读溯源/验链；
  `PUT/PATCH/DELETE /api/adjustments[…]` 一律 **405**。
- 单测与 API 验收都证明：直接改写/追加伪造 JSONL 行会使重载验链 `HASH_MISMATCH`/链断。

### 配置里的四条确定性线路（验收种子）

| routeId | 线路 | 交通管制 | 机动运力初始余数 | 验收用途 |
| --- | --- | --- | --- | --- |
| `R-NH01` | 南环环线 | 畅通（null） | 6（演示配置 8） | 题意“旁边路况畅通且有机动车的南环线路照旧开单” |
| `R-JG01` | 中山大道管制线 | 挂起（含路段/原因） | 5 | 交通管制拦阻（查询+UI+API 三重验证） |
| `R-CAP0` | 空港运力清零线 | 畅通 | 0 | 运力归零即刻拦截 |
| `R-CAP1` | 北环快线 | 畅通 | 1 | 首单消耗后余数归零、第二单被拦 |

---

## 五、实测验收证据（`npm run verify` 最近一次全量运行）

| 检视线 | 脚本 | 结果 | 关键数字 |
| --- | --- | --- | --- |
| 领域内核 | `node --test test/` | 9/9 通过 | 种子确定性、零重叠着色、像素几何、修订不可变、哈希链篡改发现 |
| ② 临调端 API | `verify-adjust-api.mjs` | **33/33** | 管制 422 不落单、清零 422、运力 1 耗尽、南环 201、v1→v2 修订、旧快照 409、405 禁改、伪造行验链失败 |
| ③ 首屏体积 | `check-budget.mjs` | **7/7** | 首屏静态 **21,493 B = 20.99 KiB**（限 123 KiB）；浏览器 decoded 同值；首屏零 wall/gantt/adjust 请求；甘特包 46.5 KiB、临调包 23.1 KiB |
| ① 布局/性能 | `verify-layout.mjs` | **23/23** | grid/dynamic 五档（3440/1920/1366/768/390）789 条班次重叠=0、溢出=0、出色块=0；往返回归 maxΔ=**0px**；标准 CLS=0、settle 后迟到 CLS=0；dynamic P90 **11.5ms**（限 20）；八趟回收+模式往返堆净增 **≈0.24 MiB**（限 12）、DOM 6540→6545 |
| ① 旧系统重演 | 同上 `legacy` | 对照成立 | 390px：**2834 对叠压 / 横溢 3181px**；768px：1366 对 / 2810px；往返 maxΔ **1598.2px**（789 条全失配）；交错重排 P90 ≈ 46.5ms |
| ② 临调端 UI | `verify-adjust-ui.mjs` | **10/10** | 真实 Chromium 点选：南环填表签发 ADJ 单、管制/清零抽屉禁用且零 POST、二次确认修订 v2、v2 开新单而 v1 旧单封存、无页面错误 |

机器可读报告：`runtime/verification-report.json` 与 `runtime/reports/*.json`；
截图证据：`runtime/shots/layout-{grid,dynamic,legacy}-*.png`、`overview-390.png`、`heap-cycle-final.png`。
（上述性能数字随机器负载有小幅波动，阈值均留有余量；P90 采样 n≈33、堆测前后各两次 `gc()`。）

### 在无浏览器的环境

`npm run verify:api` 与 `npm test`、`npm run verify:budget` 的静态模块图审计不依赖浏览器；
安装浏览器后可跑完整套件：`npx playwright install chromium`（或设置 `CHROME_EXECUTABLE=/path/to/chrome`，
Linux arm64 需自备匹配的 Chromium 与系统库/中文字体）。

---

## 六、设计取舍与说明

- **为什么零构建**：题目要求源码库只存源代码与配置清单、且首屏体积严格受限；原生 ESM + 原生 CSS
  让“首发体积”就是真实源码字节，也避免构建产物入库。服务端仅用 Node 内置模块，`npm start` 即可单机跑通。
- **两条路径都保留并可实时切换**：顶栏分段控件在 `grid / dynamic / legacy` 间切换，
  URL 也支持 `?mode=grid|dynamic|legacy&route=R-NH01`；验收脚本据此分别取证。
- **零重叠是结构性保证而非事后修补**：grid 靠网格放置算法，dynamic 靠区间着色 + 像素钳制，
  两者共用 `src/shared/layout.js` 的同一套模型；浏览器侧再用真实 DOMRect 独立审计兜底。
- **安全与边界**：静态文件解析限制在 `src/` 内；API 入参校验、版本与闸门服务端复核、
  单据资源只允许 GET/POST、账本 append-only + 哈希链；系统为单机调度场景，未引入鉴权/多租户。
