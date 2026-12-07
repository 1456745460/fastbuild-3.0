#!/usr/bin/env bash
#
# FastBuild — 创建固定代码签名身份（macOS，一次性）
#
# 为什么需要：macOS 的「本地网络」隐私授权（TCC）按签名身份 + cdhash 绑定。
# build_macos.sh 若用 ad-hoc 签名（codesign --sign -），identifier 会被派生成
# `名字-<hash>`，且 cdhash 每次构建都变，于是每次重新打包后授权都失配，
# FastBuild 在系统设置里显示开关为「开」，实际却被内核拒绝访问局域网，
# Node 侧表现为 connect EHOSTUNREACH。
#
# 本脚本生成一个自签名代码签名证书 `FastBuild Dev` 并导入登录钥匙串，
# 之后 build_macos.sh 用它签名，签名身份固定，重打包不需要重新授权。
#
# 用法：
#   ./scripts/make-signing-identity.sh            # 创建（已存在则跳过）
#   ./scripts/make-signing-identity.sh --force    # 删除后重建
#   ./scripts/make-signing-identity.sh --check    # 只检查是否已可用
#
set -euo pipefail

IDENTITY="${FASTBUILD_SIGN_IDENTITY:-FastBuild Dev}"
KEYCHAIN="${HOME}/Library/Keychains/login.keychain-db"
DAYS="${FASTBUILD_SIGN_DAYS:-3650}"
FORCE=0
CHECK=0

if [ -t 1 ]; then
  C_RESET=$'\033[0m'; C_DIM=$'\033[2m'; C_OK=$'\033[32m'
  C_WARN=$'\033[33m'; C_ERR=$'\033[31m'; C_TITLE=$'\033[36m'
else
  C_RESET=""; C_DIM=""; C_OK=""; C_WARN=""; C_ERR=""; C_TITLE=""
fi

step() { printf '\n%s▸ %s%s\n' "$C_TITLE" "$1" "$C_RESET"; }
info() { printf '  %s\n' "$1"; }
dim()  { printf '  %s%s%s\n' "$C_DIM" "$1" "$C_RESET"; }
warn() { printf '%s  ! %s%s\n' "$C_WARN" "$1" "$C_RESET"; }
die()  { printf '%s  ✗ %s%s\n' "$C_ERR" "$1" "$C_RESET" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --force|-f) FORCE=1 ;;
    --check|-c) CHECK=1 ;;
    -h|--help)  sed -n '3,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)          die "未知参数：$1（用 --help 查看用法）" ;;
  esac
  shift
done

[ "$(uname -s)" = "Darwin" ] || die "此脚本只用于 macOS"
command -v openssl >/dev/null 2>&1 || die "缺少 openssl"
command -v security >/dev/null 2>&1 || die "缺少 security（Xcode Command Line Tools）"

has_identity() {
  # 注意：不加 -v —— 未受信的自签名证书在 -v 下会被过滤（CSSMERR_TP_NOT_TRUSTED），
  # 但 codesign 依然能正常用它签名，TCC 的 designated requirement 也照常稳定。
  security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -qF "\"${IDENTITY}\""
}

# macOS 的 SecKeychainItemImport 不认 LibreSSL/OpenSSL 3 默认的 PBES2+AES p12
# （报 “MAC verification failed”），必须用 -legacy（RC2/3DES）导出。
ossl_for_p12() {
  local candidate
  for candidate in \
    /opt/homebrew/opt/openssl@3/bin/openssl \
    /opt/homebrew/opt/openssl/bin/openssl \
    /usr/local/opt/openssl@3/bin/openssl \
    /usr/local/opt/openssl/bin/openssl; do
    if [ -x "$candidate" ]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

if [ "$CHECK" -eq 1 ]; then
  if has_identity; then
    info "✓ 签名身份可用：${IDENTITY}"
    exit 0
  fi
  warn "签名身份不可用：${IDENTITY}"
  exit 1
fi

step "检查签名身份"
if has_identity; then
  if [ "$FORCE" -eq 0 ]; then
    info "✓ 已存在可用身份「${IDENTITY}」，跳过创建"
    dim "  需要重建时加 --force"
    exit 0
  fi
  warn "已存在「${IDENTITY}」，按 --force 删除后重建"
  security delete-identity -c "$IDENTITY" "$KEYCHAIN" >/dev/null 2>&1 || true
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

step "生成自签名代码签名证书"
CONF="$WORK/openssl.cnf"
cat > "$CONF" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no

[dn]
CN = ${IDENTITY}
O = FastBuild Local
C = CN

[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
EOF

openssl req -x509 -newkey rsa:2048 -sha256 -days "$DAYS" -nodes \
  -keyout "$WORK/key.pem" -out "$WORK/cert.pem" -config "$CONF" >/dev/null 2>&1 \
  || die "生成证书失败"
info "证书已生成：${IDENTITY}（${DAYS} 天）"

openssl pkcs12 -export -inkey "$WORK/key.pem" -in "$WORK/cert.pem" \
  -out "$WORK/identity.p12" -name "$IDENTITY" -passout pass:fastbuild >/dev/null 2>&1 || true

# 优先用带 -legacy 的 OpenSSL 3 重新导出，否则沿用上面的产出。
if OSSL3="$(ossl_for_p12)"; then
  "$OSSL3" pkcs12 -export -legacy -inkey "$WORK/key.pem" -in "$WORK/cert.pem" \
    -out "$WORK/identity.p12" -name "$IDENTITY" -passout pass:fastbuild >/dev/null 2>&1 \
    || warn "用 $OSSL3 导出 legacy p12 失败，尝试默认格式"
else
  warn "未找到 Homebrew 版 OpenSSL，改用系统 LibreSSL 导出 p12（导入可能失败）"
  dim "  brew install openssl@3  后重试"
fi
[ -f "$WORK/identity.p12" ] || die "导出 p12 失败"

step "导入登录钥匙串"
info "可能弹出钥匙串授权，请输入登录密码并选择「始终允许」"
if ! security import "$WORK/identity.p12" -k "$KEYCHAIN" -P fastbuild \
  -T /usr/bin/codesign -T /usr/bin/security 2>&1 | grep -q "identity imported"; then
  die "导入钥匙串失败（p12 格式或钥匙串状态问题）"
fi

# codesign 在非交互环境访问私钥需要 partition list 放行；失败不致命，会在首次签名时弹窗确认。
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "" "$KEYCHAIN" >/dev/null 2>&1 || true

step "信任证书"
if security add-trusted-cert -r trustRoot -k "$KEYCHAIN" "$WORK/cert.pem" >/dev/null 2>&1; then
  info "✓ 证书已设为信任的代码签名证书"
else
  warn "自动信任失败，请手动处理一次："
  dim "  钥匙串访问 → 证书 → 「${IDENTITY}」→ 显示简介 → 信任 → 代码签名：始终信任"
fi

step "结果"
if has_identity; then
  info "✓ 签名身份可用：${IDENTITY}"
  dim "  之后 ./build_macos.sh 会自动使用它，重新打包不再丢失「本地网络」授权"
  dim "  能否签名以实际结果为准：./build_macos.sh --no-sign 之外的打包会校验"
else
  warn "签名身份仍不可用"
  dim "  可在「钥匙串访问 → 证书助理 → 创建证书」手动创建（代码签名类型）后重试 --check"
  exit 1
fi
