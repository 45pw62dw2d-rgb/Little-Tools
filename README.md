# 课间 ClassFlow · 课堂互动教学平台

从原来的「网页班级抽人小程序」升级而来的完整课堂互动教学平台。它把 **签到、随机点名、智能分组、随堂测和学情分析** 收进同一个教师工作台，学生用手机浏览器输入课堂码和姓名就能参与。

> **正式线上地址（HTTPS）**：<https://waynevhanfirstweb.cn/>
>
> 演示课堂：课堂码 `DEMO26` · 教师管理密码 `2468`。GitHub Pages 体验版会在页面上显示“在线演示”提示。

> 正式站点运行在 Apache + Gunicorn + SQLite 上，已启用 HTTPS、systemd 开机自启和真实的多学生会话。另有 GitHub Pages 静态体验版（`localStorage`，数据只保存在当前浏览器），用于不便访问服务器时的作品演示。

## 在线体验与预览

- **正式站点**：<https://waynevhanfirstweb.cn/>
- **正式演示教师端**：<https://waynevhanfirstweb.cn/demo>
- **正式学生入口**：<https://waynevhanfirstweb.cn/join?code=DEMO26>
- **正式教师登录**：<https://waynevhanfirstweb.cn/teacher/login>
- **首页**：<https://45pw62dw2d-rgb.github.io/Little-Tools/>
- **演示教师端**：<https://45pw62dw2d-rgb.github.io/Little-Tools/teacher.html?code=DEMO26>
- **演示学生端**：<https://45pw62dw2d-rgb.github.io/Little-Tools/student.html?code=DEMO26>

演示课堂内置 36 名学生、4 次签到、4 道随堂题、9 个小组和 16 条点名记录，进入后就能看到完整的数据分析。

![课间 ClassFlow 首页](screenshots/landing.png)

| 教师工作台 | 学生端（手机） |
| --- | --- |
| ![教师工作台总览](screenshots/teacher-overview.png) | ![学生端手机页面](screenshots/student-mobile.png) |

## 功能

| 模块 | 能做什么 |
| --- | --- |
| 智能签到 | 发起签到生成 4 位签到码；学生端实时出现“立即签到”；老师端实时查看到课名单，可点姓名手动补签或取消，可结束签到并查看历史记录。 |
| 随机点名 | 支持全班 / 已签到范围；**均衡模式**从当前被点名次数最少的同学中随机抽取，确保每位同学的机会尽量均匀；学生端显示最近被点到的同学。 |
| 智能分组 | 按 2–8 人的目标规模自动均衡分组；可从全班或最新一次签到名单中抽选；组名、成员和生成来源即时可见。 |
| 随堂测 | 教师现场出题，支持 2–4 个选项；实时显示作答进度、正确率和每个选项的分布；收卷后学生端公布正确答案与回顾；发布新题自动收卷旧题。 |
| 学情分析 | 自动计算班级出勤率、答题参与率、正确率、综合投入度；提供出勤趋势、逐题表现、学生明细、积极榜和需关注名单；支持筛选、搜索与 CSV 导出。 |
| 课堂与账号 | 网页创建课堂，生成 6 位课堂码，管理密码哈希存储；支持名单导入、教师登录、多个课堂的会话记忆和演示数据一键重置。 |

综合投入度公式：**出勤率 × 40% + 答题参与率 × 30% + 正确率 × 30%**。

## 本地运行

要求 Python 3.10 及以上（已在 Python 3.14 验证）。

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
# 打开 http://127.0.0.1:5050
```

也可以使用 Flask CLI：

```bash
flask --app app run --port 5050
```

### 演示课堂

- 地址：`http://127.0.0.1:5050/demo`
- 课堂码：`DEMO26`
- 教师管理密码：`2468`

如果不想在正式部署中自动创建演示课堂，设置 `SEED_DEMO=0` 即可。

### 环境变量

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `SECRET_KEY` | Flask 会话签名密钥，生产环境必须设置为长随机字符串 | 本地开发值 |
| `CLASSFLOW_DB` | SQLite 文件位置 | `instance/classflow.sqlite` |
| `PORT` | `python app.py` 的监听端口 | `5050` |
| `SEED_DEMO` | 是否在启动时补齐演示课堂 | `1` |
| `FLASK_DEBUG` | `1` 时开启 Flask 调试模式（仅本地） | 未设置 |
| `COOKIE_SECURE` | `1` 时 Session Cookie 仅通过 HTTPS 发送 | `0` |
| `TRUST_PROXY` | `1` 时信任 Apache 的 `X-Forwarded-*`（正式环境经 Apache 反代时开启） | `0` |

## 安全加固

本轮安全迭代对应六类风险逐项处理：

- **访问控制 / IDOR**：教师与学生使用独立的 Flask Session 角色绑定。教师接口通过 `teacher_api` 校验“当前教师会话是否拥有该课堂”，学生接口通过 `student_api` 校验“该课堂的学生 token”，签到、答题、分组、题目、导出等对象全部同时按课堂 ID 校验；CSV 导出只允许已登录教师访问本课堂。学生只能读取自己的答题与身份数据，不能读取班级完整学情或教师状态。
- **XSS / CSP**：前端对用户内容统一使用 `escapeHtml` 或 `textContent`，不直接拼接未转义 HTML；后端拒绝课堂名称、教师称呼、学生姓名中的 `<`、`>` 及控制字符。页面移除了所有内联 `<script>`，CSP 响应头为 `script-src 'self'`，不允许内联或外部脚本；同时设置 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、`Permissions-Policy` 等。
- **CSRF**：每个 Session 都有随机 CSRF Token，所有页面通过 `<meta name="csrf-token">` 下发；所有 POST/PUT/PATCH/DELETE API 必须携带 `X-CSRF-Token`，否则返回 `403`。登录、建课、加入课堂后会轮换 Token。
- **CSV 公式注入**：服务端 `csv_safe_cell` 对以 `=`、`+`、`-`、`@`、Tab、CR 开头的文本单元格前置单引号；GitHub Pages 本地导出也使用相同的转义逻辑。
- **敏感信息与错误页**：生产运行关闭 debug；未处理异常只写服务端日志，页面返回通用 `500` 页面，API 返回通用 JSON，不向前端输出异常、路径或堆栈。敏感 API 与页面设置 `Cache-Control: no-store`。Apache 层隐藏服务器版本并封锁 `.git`、`.env`、`instance`、`.sql`、`.sqlite`、`.bak`、`.log`、`.py`、压缩包等敏感路径。
- **登录与暴力破解**：同一 IP + 课堂码在 15 分钟内连续失败 5 次后锁定 15 分钟并返回 `429 + Retry-After`；成功登录会清空失败记录。新建课堂的管理密码必须为 8–64 位且同时包含字母和数字。Cookie 设置 `HttpOnly`、`Secure`、`SameSite=Lax`（正式环境 `COOKIE_SECURE=1`）。

说明：公开演示账号的 `2468` 仅用于 `DEMO26` 演示课堂；真实课堂创建时必须遵循上述高强度密码规则。

## 自动化测试

```bash
pip install pytest
python -m pytest -q
```

当前 18 项 pytest 测试覆盖：页面可用性、教师鉴权与多课堂隔离、学生加入与身份、签到完整生命周期、手动补签、点名均衡与范围、分组均衡与完整性、随堂测不泄露答案 / 收卷回顾、学情指标与 CSV 导出、参数校验、名单去重、演示数据重置；以及 CSRF 拒绝/通过、越权访问矩阵、CSV 公式注入、XSS 输入边界、安全响应头与无内联脚本、Secure Cookie、登录限流与恢复、强密码策略、500 异常隐藏。

另外使用 Playwright 无头 Chromium 做过真实浏览器端到端验证：

- 落地页 → 弹窗建课 → 教师工作台；
- 独立学生浏览器加入 → 签到 → 随堂测作答 → 教师收卷 → 学生端回顾；
- 手动补签、签到实时同步、随机点名、分组、学情筛选、CSV 下载；
- 桌面 1440px 与手机 390px 布局，无横向溢出、无控制台错误。

## 目录结构

```text
.
├── app.py                    # Flask 入口、路由、业务逻辑、演示数据
├── app2.py                   # 兼容旧启动方式的别名（不再返回假数据）
├── schema.sql                # SQLite 表结构与索引
├── templates/
│   ├── index.html            # 产品落地页
│   ├── teacher.html          # 教师工作台（单页多视图）
│   ├── student.html          # 学生端
│   ├── join.html             # 学生加入
│   ├── login.html            # 教师登录
│   ├── 404.html
│   └── 500.html
├── static/
│   ├── css/                  # base / landing / workspace / student / access
│   └── js/                   # 各页面逻辑与 local-backend.js 静态演示引擎
├── tests/test_app.py         # pytest 测试
├── scripts/build_static_demo.py
├── docs/                     # 自动生成的 GitHub Pages 站点
├── requirements.txt
├── Procfile
├── render.yaml
└── README.md
```

## 数据模型

- `classrooms`：课堂名称、6 位课堂码、教师称呼、scrypt 管理密码哈希。
- `students`：课堂成员、随机 token、加入时间；`(classroom_id, name)` 唯一。
- `attendance_sessions` / `attendance_records`：签到场次、签到码、状态、每个学生的签到时间。
- `group_sets` / `groups` / `group_members`：分组历史、组名、成员；教师端只展示最新一次分组。
- `quizzes` / `answers`：题干、选项 JSON、正确答案、开放/收卷状态、学生作答。
- `calls`：随机点名记录；均衡模式基于历史次数而不是“纯随机”。

所有写入都使用参数化 SQL。删除课堂会级联清理其学生、签到、分组与题目。

## HTTP API 摘要

教师端使用 Flask session cookie，不属于教师会话或不属于该课堂的请求会返回 `401`。

```text
GET  /api/health
POST /api/classrooms                      {name, teacher_name, pin, students?}
POST /api/teacher/login                   {code, pin}
POST /api/teacher/logout
GET  /api/classrooms/<code>/teacher-state
POST /api/classrooms/<code>/students      {students}
POST /api/classrooms/<code>/join          {name}
GET  /api/classrooms/<code>/student-state
POST /api/classrooms/<code>/attendance/start                  {title?}
POST /api/classrooms/<code>/attendance/<sid>/close
POST /api/classrooms/<code>/attendance/<sid>/students/<uid>   {present}
POST /api/classrooms/<code>/attendance/checkin                {session_id}
POST /api/classrooms/<code>/groups                            {size, source}
POST /api/classrooms/<code>/quizzes                           {question, options, correct_index}
POST /api/classrooms/<code>/quizzes/<qid>/close
POST /api/classrooms/<code>/quizzes/<qid>/answer              {choice_index}
POST /api/classrooms/<code>/call                              {scope, fair}
GET  /teacher/<code>/analytics.csv
POST /api/demo/reset
```

`student-state` 在题目开放时**不会下发** `correct_index`；只有收卷后老师端和学生端都能看到正确答案与回顾。

## 部署

### 已上线：Apache + Gunicorn 正式环境

正式站点已经部署在 Apache 2.4 服务器上，由 Apache 将 HTTPS 请求反向代理到本机 Gunicorn：

```text
HTTPS (443) → Apache → 127.0.0.1:5001 → Gunicorn 23.0.0 → Flask 3.1.3 → SQLite
```

- **域名**：<https://waynevhanfirstweb.cn/>（`www` 同样可用）
- **服务管理**：`systemctl status classflow apache2`；日志：`journalctl -u classflow -f`
- **应用目录**：`/var/www/classflow`
- **持久化数据库**：`/var/www/classflow/instance/classflow.sqlite`
- **运行用户**：`www-data`（`www-data:www-data` 拥有应用目录）
- **进程配置**：1 个 Gunicorn worker × 4 线程，符合 SQLite 单写者要求
- **敏感配置**：`/etc/classflow.env`（权限 `600`，含随机 `SECRET_KEY` 与数据库路径）
- **TLS**：Let's Encrypt 证书；HTTP 80 自动 301 跳转到 HTTPS；系统任务会自动续期
- **健康检查**：<https://waynevhanfirstweb.cn/api/health>
- **旧版处理**：原来的 `lottery.service` 已停止并禁用，旧文件仍保留，可回滚；切换前的 Apache 与 systemd 配置备份在 `/root/classflow-deploy-backup-20261230/`

常用检查：

```bash
systemctl status classflow.service apache2.service
curl -fsS https://waynevhanfirstweb.cn/api/health
journalctl -u classflow.service -n 80 --no-pager
sudo certbot renew --dry-run
```

如需重新发布源码，更新后重启 Gunicorn 即可：

```bash
rsync -av --delete --exclude '.git' --exclude 'venv' --exclude 'instance' \
  ./ root@服务器地址:/var/www/classflow/
ssh root@服务器地址 'systemctl restart classflow.service'
```

### GitHub Pages 在线演示（已配置）

`docs/` 是自动生成的静态站点，启用了 `.nojekyll`。更新应用后重新生成：

```bash
python scripts/build_static_demo.py
```

Pages 站点复用 Flask 端的 HTML、CSS 和页面 JS，通过 `static/js/local-backend.js` 在浏览器中模拟 API；演示初始状态来自构建时的真实种子数据。部署后访问：

<https://45pw62dw2d-rgb.github.io/Little-Tools/>

限制：GitHub Pages 是纯静态托管，数据在访问者浏览器的 `localStorage`；不同浏览器 / 不同设备不共享数据。这是**作品在线演示**，不能替代真正的跨设备服务端。页面与 README 均对此做了明确说明。

### Render 完整服务端（多设备）

仓库里的 `render.yaml` 已配置好 Web 服务、启动命令、健康检查 `/api/health`、`SECRET_KEY` 自动生成和挂载到 `/var/data` 的 1 GB 持久化磁盘。操作步骤：

1. 在 Render 控制台选择 **New → Blueprint**，关联仓库 `45pw62dw2d-rgb/Little-Tools`。
2. Render 会读取 `render.yaml`，确认服务后创建。
3. 构建完成打开分配的 HTTPS 地址即可；课堂数据保存在 `/var/data/classflow.sqlite`，重启不丢。

> Render 的持久化磁盘需要支持磁盘的计划（当前为付费 Starter 起）。SQLite 写入请保持 **1 个 Gunicorn worker + 多线程**，不要随意增加 worker 数。

不使用 Render 时，任意能运行 Python 且提供持久化磁盘的平台都可以：

```bash
pip install -r requirements.txt
export SECRET_KEY='replace-with-a-long-random-secret'
export CLASSFLOW_DB='/data/classflow.sqlite'
export COOKIE_SECURE=1
export TRUST_PROXY=1
gunicorn app:app --bind 0.0.0.0:$PORT --workers 1 --threads 4 --timeout 60
```

没有持久化磁盘的临时容器（包括 Render Free、普通容器重建）会在重启后丢失课堂数据，不适合真实授课。

## 设计说明与边界

- 视觉方向：暖纸色 + 深松绿 + 荧光青柠，大字号中文标题与仪表盘拼贴；桌面和手机端分别排布。
- 教师端为单页多视图，不依赖前端框架或外部 CDN；断网环境下页面逻辑仍可用（页面本地产物）。
- 学生加入后通过服务端 session cookie 识别；同一浏览器清除 cookie 后需要重新输入姓名。
- 学生用已存在姓名加入视为认领已有名单身份，适合课堂低风险场景；若需要严格防止冒名，应接入学校统一身份。
- 演示密码仅用于体验，不应作为真实课堂的密码。
- 未使用前端构建工具，因此 `python app.py` 启动即可，不需要 Node。

## 从原版升级的内容

原版只有 `/api/draw` 随机抽数字（`app2.py` 甚至固定返回 `[1, 2, 3]`），没有账号、名单、签到、数据或真实部署。本版：

- 重写 Flask 后端与 SQLite 数据层，增加 18 个业务 API 与完整演示数据；
- 用真正的课堂工作台替换单页抽数字 demo，新增 5 个相互联动的教学模块；
- 增加学生端、教师登录、学生加入、404 与完整的移动端适配；
- 增加 pytest 自动化测试、CSV 导出、Render 部署配置和稳定的 GitHub Pages 在线体验；
- `app2.py` 保留为兼容入口，但不再返回假数据。

**正式线上地址：<https://waynevhanfirstweb.cn/>**
**GitHub Pages 静态体验：<https://45pw62dw2d-rgb.github.io/Little-Tools/>**
