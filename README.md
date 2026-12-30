# Career Workbench · 本地求职工作台

> **English TL;DR** — A **local-first, privacy-first** job search workbench powered by SQLite (`better-sqlite3`), Node.js, and React 19 + TypeScript. It combines 5-dimension explainable JD scoring, employer blocklist & hidden-company alerts, keyboard focus triage (`J/K/S/Q/X`), Kanban + Master-Detail Deal Memo, rule-based multi-round HR screening (WeChat-refusal & resume-revision guard), and a multi-round interview scheduler with `.ics` export and STAR prep briefs. Works 100% offline/standalone with a built-in `--demo` mode; optional OpenAI-compatible LLM and Playwright companion adapters are dry-run by default.

![Career Workbench Demo](docs/screenshots/demo-overview.png)

![Career Workbench Candidates Master-Detail](docs/screenshots/demo-candidates.png)

---

## 为什么做 Career Workbench？

大多数开源求职追踪工具都是英文优先的纯手动看板 CRUD，且依赖 Supabase 或云端数据库部署。**Career Workbench** 面向注重隐私与效率的中文求职者：

1. **纯本地优先，零隐私上云**：单机 SQLite 存储，简历、薪资诉求、屏蔽公司名单与 HR 聊天记录全部留在自己电脑里。
2. **闭环工作流，不只是看板**：从岗位入库、五维评分、键盘速审、多轮 HR 沟通二筛，到面试排期、`.ics` 日历导出与作战简报一气呵成。
3. **默认安全克制（Human-in-the-loop）**：所有对外沟通/投递默认 **Dry-run 预演**，必须显式传入布尔 `live: true` 才会触发真实动作，拒绝盲目海投。
4. **白纸阅读型高对比界面**：浅色 `.is-paper` 排版，配合 `ScoreRing`、`QuotaRing`、简报头与单一可折叠终端栏，让高频读 JD 与筛消息不费眼。

---

## 核心功能

- **五维可解释 JD 评分**：按职能匹配、行业契合、管理范围、业务规模与差异化优势（默认支持 AI 增效信号）计算 0–100 分，并标注硬性门槛预警（如外语、年限/薪资差异）。
- **屏蔽公司名单与匿名风险预警**：自动按公司全称/简称包含匹配现雇主或关联公司；遇到“某国内大型科技公司”等匿名猎头岗位且命中高风险行业词时，自动标橙提醒人工复核。
- **高效初筛体验**：
  - `列表 + 详情` 主从备忘录视图；
  - `流程看板`（待看 / 有意向 / 已投递 / 已忽略）；
  - `专注速审` 键盘流（`J/K` 上下切换、`S` 有意向、`Q` 加入队列、`X` 忽略、`Esc` 退出）。
- **多轮 HR 沟通二筛**：
  - 自动提取薪资、办公地点、作息（如双休/大小周红线淘汰）；
  - 支持“要求加微信”礼貌拒绝并引导平台内沟通；
  - 支持“要求改简历”区分合理/不合理并交由本人拍板审批；
  - 支持本地起草与附件简历发送前 Dry-run 预检。
- **多轮面试日程中心**：支持线上/线下/电话多轮管理、时间冲突检测、`.ics` 日历文件导出以及基于 JD + 个人档案自动生成的 **STAR 面试准备简报**。
- **一键演示模式（Demo Mode）**：内置 12 个完全虚构的示例岗位、4 个覆盖典型场景的 HR 会话与 3 场面试，克隆后 10 秒即可完整体验。
- **可选增强模块**：
  - **OpenAI 兼容 AI 评估/润色**：配置 `.env` 中 `OPENAI_API_KEY` 后自动启用；留空则纯本地确定性规则运行。
  - **可选浏览器伴随适配器**（`engine/job_crawler.cjs` / `engine/job_applier.cjs` / `engine/job_messenger.cjs`）：面向 BOSS直聘 / 猎聘的本机个人辅助脚本，默认只读/Dry-run，遇验证码交由本人手动处理。

---

## 3 步快速开始（10 秒体验演示模式）

环境要求：Node.js `>= 20.0.0`

```bash
# 1. 克隆并安装前后端依赖
git clone https://github.com/youyi666/career-workbench.git
cd career-workbench
npm run install:all

# 2. 构建前端
npm run build

# 3. 启动演示模式（自动生成虚构示例数据，与你的真实 data/ 完全隔离）
npm run demo
```

浏览器打开 `http://127.0.0.1:9010` 即可体验完整工作台。

---

## 配置个人真实数据（本地私有，不入 Git）

所有真实数据文件均已在 `.gitignore` 中排除：

1. **个人档案与评分权重**：复制模板并按自身经历修改
   ```bash
   cp data/candidate_profile.example.json data/candidate_profile.json
   cp data/job_blocklist.example.json data/job_blocklist.json
   cp data/resume_content.example.md data/resume_content.md
   ```
2. **（可选）OpenAI 兼容 AI 接口**：
   ```bash
   cp .env.example .env
   # 填写 OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_MODEL（留空也能正常使用全部规则引擎功能）
   ```
3. **启动个人模式**：
   ```bash
   npm start
   ```
4. **手动录入岗位（无需任何爬虫）**：可直接在页面或通过接口 `POST /api/jobs/manual` 录入岗位并自动执行屏蔽校验与五维打分。

---

## 可选：浏览器伴随适配器

本项目核心功能**不依赖任何爬虫或浏览器自动化**即可 100% 独立使用。如需使用 `engine/` 下的本机伴随脚本，请自行安装 Playwright 浏览器引擎：

```bash
npm install playwright
npx playwright install chromium
```

示例（仅本机 Dry-run 预检）：

```bash
node engine/job_crawler.cjs login --platform=boss
node engine/job_applier.cjs --live=0 --limit=5 --daily-limit=20
node engine/job_messenger.cjs --platforms=boss,liepin --live=0
```

---

## 目录结构

```text
career-workbench/
├── data/                 # 仅提交 *.example.* 通用模板；真实简历/屏蔽名单已 gitignore
├── docs/screenshots/     # 演示截图
├── engine/               # 纯 Node.js 核心引擎（SQLite 存储、五维评分、屏蔽规则、二筛状态机、演示数据、可选平台适配器）
│   ├── platforms/        # 可选平台页面解析适配器（BOSS直聘 / 猎聘）
│   └── tests/            # 引擎单元测试
├── scripts/
│   └── privacy_audit.cjs # 开源发布前通用密钥/隐私扫描脚本
├── server/               # 独立 HTTP API + SPA 静态服务
│   └── tests/            # 服务端接口与安全门禁测试
└── web/                  # React 19 + Vite + TypeScript 浅色白纸工作台前端
```

---

## 开发与校验命令

```bash
npm run typecheck      # TypeScript 类型检查
npm run build          # 构建前端到 web/dist/
npm test               # 运行引擎 + 服务端 + 前端全量测试
npm run privacy:check  # 扫描密钥、手机号、邮箱与绝对路径
```

---

## 合规与责任声明（Important Notice）

- 本项目以 **MIT License** 开源，定位为**本地个人求职效率与信息管理工具**。
- 任何可选的浏览器伴随脚本仅面向用户本人已登录的浏览器会话辅助使用，**不包含且严禁用于验证码绕过、反风控破解、批量垃圾骚扰或违反目标平台服务条款（ToS）的自动化行为**。
- 请务必遵守各招聘平台的使用协议与当地法律法规，因不当使用产生的账号风险或合规责任由使用者自行承担。
- 开源仓库中不包含任何真实个人简历、招聘方隐私数据或平台凭证，所有演示数据均为虚构示例。
