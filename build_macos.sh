#!/usr/bin/env bash
#
# FastBuild — macOS 一键打包（Tauri .app）
#
# 流程：检查环境 → 安装依赖（首次）→ npm run tauri:build
#       （自动 vite build + sidecar 打包）→ ad-hoc 签名 → 打印产物。
#
# 用法：
#   ./build_macos.sh              # 打包 .app
#   ./build_macos.sh --dmg        # 同时打 .app 与 .dmg
#   ./build_macos.sh --clean      # 先清理前端 / sidecar 中间产物
#   ./build_macos.sh --no-sign    # 跳过 ad-hoc 签名
#   ./build_macos.sh --open       # 打完直接打开 App
#   ./build_macos.sh --help
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

CLEAN=0
DMG=0
SIGN=1
LAUNCH=0

if [ -t 1 ]; then
  C_RESET=$'\033[0m'; C_DIM=$'\033[2m'; C_OK=$'\033[32m'
  C_WARN=$'\033[33m'; C_ERR=$'\033[31m'; C_TITLE=$'\033[36m'
else
  C_RESET=""; C_DIM=""; C_OK=""; C_WARN=""; C_ERR=""; C_TITLE=""
fi

usage() {
  sed -n '3,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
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
    --open|-o)    LAUNCH=1 ;;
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
if [ ! -d node_modules ] || [ ! -x node_modules/.bin/tauri ]; then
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
if [ "$SIGN" -eq 1 ]; then
  step "ad-hoc 签名"
  if codesign --force --deep --sign - "$APP_PATH" 2>/dev/null; then
    codesign --verify --deep --strict "$APP_PATH" >/dev/null 2>&1 \
      && info "签名校验通过" \
      || warn "签名完成但校验未通过，本机运行通常仍可用"
  else
    warn "ad-hoc 签名失败，跳过（本机运行一般不受影响）"
  fi
fi

# ── 完成 ────────────────────────────────────────────────────────────────────
APP_SIZE="$(du -sh "$APP_PATH" | awk '{print $1}')"
printf '\n%s✅ 打包完成%s\n' "$C_OK" "$C_RESET"
info "App    ${APP_PATH}（${APP_SIZE}）"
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
