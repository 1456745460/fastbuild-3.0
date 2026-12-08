#!/usr/bin/env bash
#
# FastBuild — macOS 一键打包（Tauri .app）
#
# 流程：检查环境 → 安装依赖（首次）→ npm run tauri:build
#       （自动 vite build + sidecar 打包）→ 固定身份签名 → 打印产物 → 打开 Finder。
#
# 签名说明：优先使用固定签名身份（默认 FastBuild Dev，由
# scripts/make-signing-identity.sh 一次性创建）。ad-hoc 签名每次构建都会换身份，
# 会让 macOS「本地网络」授权失效，表现为 App 内连不上内网服务器（EHOSTUNREACH）。
#
# 用法：
#   ./build_macos.sh              # 打包 .app
#   ./build_macos.sh --dmg        # 同时打 .app 与 .dmg
#   ./build_macos.sh --clean      # 先清理前端 / sidecar 中间产物
#   ./build_macos.sh --install    # 打包后覆盖安装到 /Applications
#   ./build_macos.sh --no-sign    # 跳过签名
#   ./build_macos.sh --open       # 打完直接打开 App
#   ./build_macos.sh --no-finder  # 打完后不自动在 Finder 里打开产物目录
#   ./build_macos.sh --help
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

CLEAN=0
DMG=0
SIGN=1
LAUNCH=0
INSTALL=0
FINDER=1
SIGN_IDENTITY="${FASTBUILD_SIGN_IDENTITY:-FastBuild Dev}"

if [ -t 1 ]; then
  C_RESET=$'\033[0m'; C_DIM=$'\033[2m'; C_OK=$'\033[32m'
  C_WARN=$'\033[33m'; C_ERR=$'\033[31m'; C_TITLE=$'\033[36m'
else
  C_RESET=""; C_DIM=""; C_OK=""; C_WARN=""; C_ERR=""; C_TITLE=""
fi

usage() {
  sed -n '3,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

step() { printf '\n%s▸ %s%s\n' "$C_TITLE" "$1" "$C_RESET"; }
info() { printf '  %s\n' "$1"; }
dim()  { printf '  %s%s%s\n' "$C_DIM" "$1" "$C_RESET"; }
warn() { printf '%s  ! %s%s\n' "$C_WARN" "$1" "$C_RESET"; }
die()  { printf '%s  ✗ %s%s\n' "$C_ERR" "$1" "$C_RESET" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --clean|-c)   CLEAN=1 ;;
    --dmg|-d)     DMG=1 ;;
    --no-sign)    SIGN=0 ;;
    --install|-i) INSTALL=1 ;;
    --identity=*) SIGN_IDENTITY="${1#*=}" ;;
    --open|-o)    LAUNCH=1 ;;
    --no-finder)  FINDER=0 ;;
    -h|--help)    usage; exit 0 ;;
    *)            die "未知参数：$1（用 --help 查看用法）" ;;
  esac
  shift
done

# ── 环境检查 ────────────────────────────────────────────────────────────────
step "检查环境"

[ "$(uname -s)" = "Darwin" ] || die "此脚本只用于 macOS 打包，当前系统：$(uname -s)"

need() {
  command -v "$1" >/dev/null 2>&1 || die "缺少命令：$1${2:+（$2）}"
}
need node  "建议安装 Node.js 20+"
need npm
need rustc "安装：https://rustup.rs"
need cargo
need codesign "安装 Xcode Command Line Tools：xcode-select --install"

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
TRIPLE="$(rustc -vV | sed -n 's/^host: //p')"
[ -n "$TRIPLE" ] || die "无法从 rustc -vV 解析 target triple"
case "$TRIPLE" in
  *aarch64*) ARCH="arm64" ;;
  *x86_64*)  ARCH="x86_64" ;;
  *)         ARCH="$TRIPLE" ;;
esac

info "Node  $NODE_VERSION"
info "Rust  $(rustc --version | sed 's/^rustc //')"
info "目标  ${TRIPLE}（${ARCH}）"
[ "$NODE_MAJOR" -ge 20 ] || warn "Node 低于 20，Node SEA sidecar 可能打包失败"

# ── 依赖 ────────────────────────────────────────────────────────────────────
if [ ! -d node_modules ] || [ ! -x node_modules/.bin/tauri ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  step "安装 npm 依赖"
  npm install
else
  dim "npm 依赖已就绪，跳过 npm install"
fi

PRODUCT="$(node -p "require('./src-tauri/tauri.conf.json').productName")"
VERSION="$(node -p "require('./src-tauri/tauri.conf.json').version")"
info "打包  $PRODUCT $VERSION"

# ── 清理 ────────────────────────────────────────────────────────────────────
if [ "$CLEAN" -eq 1 ]; then
  step "清理中间产物"
  rm -rf dist dist-sidecar
  rm -f "src-tauri/binaries/fastbuild-server-$TRIPLE"
  dim "已删除 dist/、dist-sidecar/、sidecar 二进制（Rust target 保留以加速增量编译）"
fi

# ── 构建 ────────────────────────────────────────────────────────────────────
BUNDLES="app"
[ "$DMG" -eq 1 ] && BUNDLES="app,dmg"

step "构建 Tauri 应用（bundles: ${BUNDLES}）"
dim "beforeBuildCommand 会自动执行 vite build 与 sidecar 打包，首次构建需数分钟"
START=$SECONDS
npm run tauri:build -- --bundles "$BUNDLES"
DURATION=$((SECONDS - START))
info "构建耗时 $((DURATION / 60))m$((DURATION % 60))s"

# ── 定位产物 ────────────────────────────────────────────────────────────────
BUNDLE_DIR="src-tauri/target/release/bundle"
APP_PATH="$BUNDLE_DIR/macos/$PRODUCT.app"
if [ ! -d "$APP_PATH" ]; then
  FOUND_APP="$(find src-tauri/target -maxdepth 5 -type d -name "$PRODUCT.app" -path '*/bundle/macos/*' 2>/dev/null | head -n 1)"
  [ -n "$FOUND_APP" ] || die "未找到打包产物 $PRODUCT.app"
  APP_PATH="$FOUND_APP"
fi

# ── 签名 ────────────────────────────────────────────────────────────────────
# 固定签名身份 → designated requirement 稳定 → 重新打包后 macOS「本地网络」授权依然有效。
# ad-hoc 签名（--sign -）的 identifier 是派生出来的、cdhash 每次都变，授权必然失配。
# 不用已弃用的 --deep：先签内层 sidecar，再签 App 外层。
sign_app() {
  local identity="$1"
  local sidecar="$APP_PATH/Contents/MacOS/fastbuild-server"
  if [ -f "$sidecar" ]; then
    codesign --force --sign "$identity" "$sidecar" 2>/dev/null \
      || warn "sidecar 签名失败（不影响本机运行）"
  fi
  codesign --force --sign "$identity" "$APP_PATH"
}

if [ "$SIGN" -eq 1 ]; then
  step "代码签名"
  # 不加 -v：未受信的自签名证书在 -v 下会被过滤，但 codesign 仍能用它签名。
  if security find-identity -p codesigning 2>/dev/null | grep -qF "\"$SIGN_IDENTITY\""; then
    if sign_app "$SIGN_IDENTITY" 2>/dev/null; then
      codesign --verify --strict "$APP_PATH" >/dev/null 2>&1 \
        && info "已用固定身份「${SIGN_IDENTITY}」签名，重新打包不需要重新授权本地网络" \
        || warn "签名完成但校验未通过，本机运行通常仍可用"
    else
      warn "用「${SIGN_IDENTITY}」签名失败，回退 ad-hoc"
      sign_app - 2>/dev/null \
        || warn "ad-hoc 签名失败，跳过（本机运行一般不受影响）"
    fi
  else
    warn "未找到签名身份「${SIGN_IDENTITY}」，回退 ad-hoc 签名"
    dim "  一次性创建固定身份（推荐）：./scripts/make-signing-identity.sh"
    warn "ad-hoc 签名的身份每次构建都会变，App 内会连不上内网服务器（EHOSTUNREACH）"
    dim "  届时到 系统设置 → 隐私与安全性 → 本地网络 把 FastBuild 关掉再打开"
    sign_app - 2>/dev/null \
      || warn "ad-hoc 签名失败，跳过（本机运行一般不受影响）"
  fi
fi

# ── 安装 ────────────────────────────────────────────────────────────────────
# 只保留一份身份：从 target/release 直接运行会与 /Applications 的副本产生两个
# 不同签名身份，本地网络授权会对不上。
if [ "$INSTALL" -eq 1 ]; then
  step "安装到 /Applications"
  DEST="/Applications/$PRODUCT.app"
  if pgrep -f "$DEST/Contents/MacOS" >/dev/null 2>&1; then
    dim "先退出正在运行的 $PRODUCT"
    osascript -e "tell application \"$PRODUCT\" to quit" >/dev/null 2>&1 || true
    sleep 2
  fi
  if [ -d "$DEST" ]; then
    rm -rf "$DEST.previous"
    mv "$DEST" "$DEST.previous"
    dim "旧版本已保留：$DEST.previous"
  fi
  cp -R "$APP_PATH" "$DEST"
  info "已安装：$DEST"
fi

# ── 完成 ────────────────────────────────────────────────────────────────────
APP_SIZE="$(du -sh "$APP_PATH" | awk '{print $1}')"
printf '\n%s✅ 打包完成%s\n' "$C_OK" "$C_RESET"
info "App    ${APP_PATH}（${APP_SIZE}）"
[ "$INSTALL" -eq 1 ] && info "安装   /Applications/$PRODUCT.app"
if [ "$DMG" -eq 1 ]; then
  DMG_FILE="$(ls -1 "$BUNDLE_DIR"/dmg/*.dmg 2>/dev/null | head -n 1 || true)"
  if [ -n "$DMG_FILE" ]; then
    info "DMG    ${DMG_FILE}（$(du -sh "$DMG_FILE" | awk '{print $1}')）"
  else
    warn "未找到 .dmg 产物"
  fi
fi
dim "运行：open \"$APP_PATH\""

if [ "$LAUNCH" -eq 1 ]; then
  step "打开 App"
  open "$APP_PATH"
fi

# ── Finder ──────────────────────────────────────────────────────────────────
# 默认在 Finder 里打开产物目录，方便直接拖拽分发；无 GUI（SSH / CI）时用 --no-finder 跳过。
if [ "$FINDER" -eq 1 ]; then
  OUT_DIR="$(cd "$(dirname "$APP_PATH")" && pwd)"
  step "在 Finder 中打开产物目录"
  if open "$OUT_DIR" >/dev/null 2>&1; then
    info "已打开：${OUT_DIR}"
  else
    warn "无法打开 Finder，请手动查看：${OUT_DIR}"
  fi
fi
