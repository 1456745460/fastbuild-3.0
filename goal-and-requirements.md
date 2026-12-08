---
id: fastbuild-web
type: goal-and-requirements
status: active
title: FastBuild 快速部署控制台
tags: [deployment, web, rebuild]
---

# FastBuild 快速部署控制台

把本地管理项目、构建产物、SSH 发布到服务器的整套操作，收进一个本机运行的 Web 控制台。

## Overview

FastBuild 是一个单人使用的本地部署工具：维护需要发布的 Spring Boot / Vite 项目与 SSH 服务器，
在项目集里一键构建并发布到远程目录，发布前自动把线上旧产物改名为带时间戳的备份，并可从页面浏览、
清理这些备份。本次用它替换原来的 PyQt6 桌面实现（fastBuild2），技术栈为 Vite + Vue 3 +
Element Plus 前端，Node.js 服务执行本地构建与 SSH 操作；布局与功能对齐原版，视觉改为 VS Code
主题 `theme-genie-dark` 的配色。

## Problem

原实现绑定 PyQt6，界面与逻辑混在桌面进程里：改一个字段、加一处提示都要同时动 QSS 与 Python，
也无法在别的设备上打开。构建命令、SSH 上传、备份规则散落在 UI 线程与若干对话框里，排查一次部署
只能靠滚动一份不可复制的日志框。

## Capabilities

- **项目集**：列表展示项目名称、类型、服务器、目标目录；按名称、类型、服务器、目录、构建目标、
  产物搜索；新增、编辑、删除；拖拽行调整顺序并立即保存（搜索过滤中禁用拖拽）。
- **服务器**：维护名称、IP、端口、用户名、密码；新增、编辑、删除；保存前可测试 SSH 连接
  （超时 30s，握手慢的服务器不会误报失败）。
- **项目配置**：项目名称、类型（auto / Spring Boot / Vite）、本地目录；从已保存服务器选择连接
  参数（也可手填）；服务器目录与启动命令；构建目标（Spring profile 或 npm script，按目录与类型
  自动扫描）；JDK 路径。名称、项目目录、服务器 IP、服务器目录为必填。
- **JDK**：扫描本机 JAVA_HOME、PATH、常见安装目录与系统 JDK 列表，展示可用的 JDK home；
  扫描进度可见，结果供项目配置选择。
- **Maven**：全局本地仓库、settings.xml、mvn 可执行文件；保存后作为所有项目的默认值，
  项目级配置优先。
- **构建与部署**：Spring Boot 用 Maven（或 Gradle wrapper）打 jar，Vite 依次执行 npm install 与
  npm run `<script>` 并打包 dist 为 zip；SSH 上传到目标同级的唯一临时路径，旧目标存在时改名为
  `.bak_YYYYMMDDHHmm`，然后切换到新产物；按配置在远程目标目录执行启动命令。
- **产物选择**：一次构建得到多个 Spring Boot jar 时要求选择上传目标，记住上次选择并自动复用。
- **一屏布局**：应用壳层占满窗口，不出现整页滚动条。列表表格占满标题下方剩余高度，在表体内部滚动；部署日志在日志面板内部滚动。无独立滚动区的短页（如 Maven）窗口极矮时，只允许内容区滚动，页头保持可见。
- **部署日志**：实时输出构建与远程命令日志、上传进度条、停止部署、结束后返回项目集。日志按约
  80ms 的窗口批量渲染并保留最近 2000 行：javac verbose 这类每秒数百行的输出不会把 WebView 主
  线程占满，界面保持可交互，「停止部署」随时能点。
- **生产确认**：项目名命中 prd / prod / 外网 / 生产 / 线上 时，部署前先弹确认，默认否。
- **备份浏览**：按与部署一致的命名规则列出服务器上的历史备份（时间、大小），勾选后确认删除，
  不提供回退。

## Non-Goals

- 不复刻 PyQt 界面的 QSS 细节；只对齐布局与交互。
- 不做多用户、账号体系与远程托管；服务只监听本机。
- 同一时刻只允许一个部署任务：已有部署在跑时，其它项目点「部署」直接提示并拒绝。
- 不做移动端适配。
- 不新增部署历史、回退或定时任务。

## Security Boundaries

- 服务只监听 `127.0.0.1`，但这不阻止浏览器跨源请求：接口层只接受回环 Host（拒绝 DNS rebinding）
  与已知前端来源（Vite `5173`、Tauri 页面），未知 Origin 与跨站请求一律拒绝（403）。
- Tauri 打包版为 sidecar 生成随机 token（仅经 `--token` 传给自己的子进程），所有 `/api` 请求必须携带；
  SSE 用 `?token=` 传递。抢占本地端口的进程拿不到 token。
- 项目名称、项目目录、服务器 IP、服务器目录为接口层必填；服务器目录必须是可定位的绝对路径
  （`/`、`.`、`..`、`~/...` 与相对路径在部署时直接报错）。
- 启动命令只允许单行（≤ 500 字符），并在 60s 未退出时按「仍在运行」处理。
- 生产确认在界面与接口两侧生效：`POST /api/deploys` 对生产项目要求 `confirmProduction: true`。

## Technology

| Aspect | Choice | Rationale |
|---|---|---|
| 前端 | Vite + Vue 3 + Element Plus | 用户指定；Element Plus 覆盖表格、表单、弹窗、消息等管理界面所需组件 |
| 后端 | Node.js（Express） | 用户指定 Node；本地进程可直接调用 mvn/npm 并维持 SSH 会话 |
| 桌面壳 | Tauri 2 | 用户选定；前端内嵌，Node 服务作为 sidecar 随窗口启动，退出时一并停止。窗口设 `dragDropEnabled: false`：Tauri 默认的原生文件拖放会接管拖拽会话，页面内 HTML5 拖拽收不到 `dragover`/`drop`（表现为行能拖起但不落位）；关掉后拖拽交回 WebView。应用不需要从 Finder 拖入文件，没有功能损失。 |
| 传输 | REST + SSE | 构建日志与上传进度是单向流，SSE 比 WebSocket 简单且可自动重连 |
| 数据 | `~/.fastbuild/*.json` | 沿用原版目录与字段结构，已有项目、服务器与 Maven 配置直接可用 |
| SSH | ssh2 | 原生 Node 实现 SFTP 上传与远程命令，替代 paramiko。连接超时：测试连接 30s，部署与备份浏览 45s —— 有服务器（sshd `GSSAPIAuthentication yes`）握手固定要 10s 以上，10s 级超时会全程失败。 |
| 打包分发 | Tauri bundle + 固定自签名身份 `FastBuild Dev` | macOS 的「本地网络」隐私授权（TCC）按签名身份 + cdhash 绑定。ad-hoc 签名（`codesign --sign -`）的 identifier 是派生的、cdhash 每次构建都变，于是重打包后授权必然失配：设置面板显示开关为「开」，进程却被内核拒绝访问局域网，Node 侧表现为 `connect EHOSTUNREACH`。固定证书签名的 designated requirement 稳定，重打包不需要重新授权；`src-tauri/Info.plist` 同时声明 `NSLocalNetworkUsageDescription`（macOS 15+ 必需）。 |
| 视觉 | `theme-genie-dark` 配色 | 用户指定：`#11111B` / `#181825` / `#1e1e2e` / `#313244` 层级，`#32E6B9` 强调色，`#F85149` 危险色 |
