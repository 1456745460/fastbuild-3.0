# FastBuild — 快速部署控制台

用 Vite + Vue 3 + Element Plus + Node.js 实现的本机部署工具：维护 Spring Boot / Vite 项目，
在项目集里一键构建，通过 SSH 发布到服务器，并保留带时间戳的旧版本备份。可打包为 Tauri 桌面应用。

## 功能

- **项目集**：项目列表、搜索、新增 / 编辑 / 删除、↑ ↓ 排序、部署、浏览备份；生产环境项目部署前确认。
- **服务器**：SSH 服务器增删改，保存前可测试连接。
- **项目配置**：服务器选择（或手填）、目标目录、启动命令、构建目标（Spring profile / npm script）、JDK。
- **JDK**：扫描 JAVA_HOME、PATH、常见安装目录与系统 JDK 列表。
- **Maven**：全局本地仓库、settings.xml、mvn 可执行文件，项目级配置可覆盖。
- **构建与部署**：Maven / Gradle 打包 jar，或 npm install + build 打包 dist；SSH 上传、备份旧目标、切换新版本、执行启动命令。
- **产物选择**：一次构建出多个 jar 时选择上传产物，并记住上次选择。
- **部署日志**：实时日志与上传进度、停止部署、日志复制、自动滚动。
- **备份浏览**：按部署规则列出远程备份（时间、大小），勾选删除。

## 技术栈

| 层 | 选型 |
|---|---|
| 前端 | Vite 7、Vue 3、Vue Router、Element Plus（暗色主题） |
| 后端 | Node.js、Express、ssh2、archiver |
| 桌面壳 | Tauri 2（按需启动 Node sidecar） |
| 数据 | `~/.fastbuild/*.json`（与原 PyQt 版字段兼容） |

配色取自 VS Code 主题 `theme-genie-dark`：`#11111b` / `#181825` / `#1e1e2e` / `#313244`
层级，`#32e6b9` 强调色，`#f85149` 危险色。

## 快速开始

```bash
npm install

# 开发：Vite (5173) + API (8787)
npm run dev:all

# Web 生产模式：构建前端并由 Node 服务提供，http://127.0.0.1:47821
npm run build
npm start

# 桌面应用开发 / 打包
npm run tauri:dev
npm run tauri:build
```

`tauri:build` 的产物：

```
src-tauri/target/release/bundle/macos/FastBuild.app
```

### 桌面版空闲回收

打包版连续 30 秒没有新请求时检查任务状态。部署、等待选择产物、扫描或远程操作期间保留服务。空闲时释放 Node 进程，下次请求自动唤醒。主动隐藏或最小化窗口后，若停留在项目集、服务器、JDK 或 Maven 页面，且没有打开弹窗、输入搜索词或待保存的修改，应用会自动退出。再次使用时重新打开 FastBuild 即可。部署日志页会保留窗口。

部署日志在前后端各保留最近 2000 行，最多 1,048,576 个 UTF-16 码元。单行超过 16,384 个码元时分段显示。

### macOS 一键打包

`build_macos.sh` 把环境检查、依赖安装、`tauri build`、ad-hoc 签名和产物打印串起来，
结束时自动用 Finder 打开 `src-tauri/target/release/bundle/macOS` 目录：

```bash
./build_macos.sh              # 打包 .app，完成后自动打开 Finder
./build_macos.sh --dmg        # 同时产出 .dmg
./build_macos.sh --clean      # 先清理 dist/、dist-sidecar/ 与 sidecar 二进制
./build_macos.sh --open       # 打完直接打开 App
./build_macos.sh --no-finder  # 不自动打开 Finder（SSH / CI 等无 GUI 环境）
```

脚本按 `rustc -vV` 的 host triple 打包（如 `aarch64-apple-darwin`），不做交叉编译；
签名后可执行 `codesign --verify --deep --strict src-tauri/target/release/bundle/macos/FastBuild.app` 复核。

打包流程会先用 esbuild 把 Node 服务打成单文件，再用 Node SEA 生成
`src-tauri/binaries/fastbuild-server-<target>`，供 Tauri 作为 sidecar 启动。

## 数据目录

默认 `~/.fastbuild`（可用 `FASTBUILD_HOME` 覆盖）：

| 文件 | 内容 |
|---|---|
| `projects.json` | 项目列表，数组顺序即列表排序 |
| `servers.json` | SSH 服务器 |
| `maven.json` | 全局 Maven 配置 |

与原 PyQt 版共用同一份数据，可直接读取；旧字段 `startup_dir` 会自动迁移为 `startup_command`。
SSH 密码以明文保存在本机 JSON 中（与原版行为一致），请自行保护该目录权限。

## 部署规则

- **Spring Boot**：上传 jar 到目标目录；目标 jar 已存在时先改名为 `<jar>.bak_YYYYMMDDHHmmss`。
- **Vite**：构建 `dist` 并打 zip，上传到目标同级临时目录，解压后把旧目录改名为
  `<目录名>.bak_YYYYMMDDHHmmss`，再切换到新目录。
- 服务器目录必须是可定位的**绝对路径**（以 `/` 开头）；`/`、`.`、`..`、`~/app` 与相对路径会直接报错。
- 新文件先上传到唯一临时路径；准备失败不移动线上旧目标。
- 切换新版本失败时自动把旧目标移回原位（回滚）；备份目标重名时停止部署，不覆盖已有备份。
- 部署完成后清理远程临时文件（下次部署开始前也会再清一次残留）；按配置执行 `cd <目标目录> && <启动命令>`。
- 启动命令只允许单行（换行会被规整为空格）；若 60s 内没有退出，按“仍在运行”处理并断开输出。
- 前端项目依赖未变化时跳过安装，有 lockfile 时使用 `npm ci`。
- 同一时刻只允许一个部署任务，重复触发会提示并拒绝。
- 旧备份名（`YYYYMMDDHHmm`）仍可浏览与删除，新建备份精确到秒。
- 项目名称包含 `prd`、`prod`（按英文词边界）、`外网`、`生产`、`线上` 时，部署前先确认；接口层也要求带确认标记。

## 目录结构

```
server/                 Node 服务
  index.js              HTTP API、静态资源、SSE
  store.js              ~/.fastbuild JSON 读写与字段归一化
  detector.js           项目类型与构建目标扫描
  deploy.js             构建 + SSH 发布流水线
  deploy-manager.js     单部署会话、SSE 事件与产物选择
  backup.js             远程备份识别、列举、删除
  jdk.js                JDK 扫描
  ssh.js                ssh2 连接、远程命令、SFTP 上传
src/                    Vue 前端
  views/                项目集、服务器、JDK、Maven、部署日志
  components/           侧边栏、页头、弹窗
  styles/theme.css      设计令牌与 Element Plus 暗色覆盖
src-tauri/              Tauri 壳（Rust + 配置 + 图标）
scripts/build-sidecar.mjs  Node 服务 → SEA 可执行文件
```

## 端口

| 端口 | 用途 |
|---|---|
| 5173 | Vite 开发服务 |
| 8787 | 开发模式 API（Vite 代理 `/api`） |
| 47821 | 生产 / Tauri sidecar API |

服务只监听 `127.0.0.1`，但这并不阻止浏览器跨源请求，因此还需要应用层边界：

- 只接受**回环 Host**（`127.0.0.1` / `localhost` / `::1`），挡住 DNS rebinding。
- 带 `Origin` 的请求必须来自已知前端：`http://127.0.0.1:5173`、`http://localhost:5173` 或 Tauri 页面；
  其它来源一律 403，且不再回显通配的 `Access-Control-Allow-Origin`。
- 无 `Origin` 的跨站请求（`Sec-Fetch-Site: cross-site`）一律 403。
- Tauri 打包版每次启动生成随机 token，只通过 `--token` 参数交给自己的 sidecar；
  前端经 Rust 命令 `fastbuild_runtime` 取得后随每个请求发送（SSE 用 `?token=`）。
  抢占 47821 的其它进程拿不到 token，也看不到 SSH 密码。

本地校验：`npm run check`（语法 + 单元测试），CI 见 `.github/workflows/ci.yml`。
