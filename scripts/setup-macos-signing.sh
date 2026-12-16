#!/bin/bash
set -euo pipefail
umask 077

[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || exit 1
: "${MACOS_SIGNING_CERTIFICATE:?缺少 Codex Hub 签名证书}"
: "${MACOS_SIGNING_CERTIFICATE_PASSWORD:?缺少签名证书密码}"

work="$(mktemp -d "${RUNNER_TEMP:?}/codex-hub-sign.XXXXXXXX")"
keychain="$work/signing.keychain-db"
password="$(openssl rand -hex 32)"
trap 'rm -f "$work/signing.p12" "$work/signing.pem"' EXIT

printf '%s' "$MACOS_SIGNING_CERTIFICATE" | /usr/bin/openssl base64 -d -A -out "$work/signing.p12"
/usr/bin/openssl pkcs12 -in "$work/signing.p12" -passin env:MACOS_SIGNING_CERTIFICATE_PASSWORD \
  -clcerts -nokeys | /usr/bin/openssl x509 -out "$work/signing.pem"
fingerprint="$(/usr/bin/openssl x509 -in "$work/signing.pem" -noout -fingerprint -sha256 | cut -d= -f2)"
if [[ "$fingerprint" != "45:EF:C0:8A:4A:26:7B:02:A8:16:25:D7:6D:6D:9F:EA:CF:10:AD:88:B4:69:DA:98:D1:75:B5:D5:CA:90:53:67" ]]; then
  echo "::error::签名证书与 Codex Hub 固定证书不符"
  exit 1
fi

# 仅在本次 GitHub 托管的 macOS 构建机中导入，打包失败也要移除临时钥匙串。
# codesign 指定 --keychain 仍需在用户搜索列表中找到该钥匙串。保留构建机原有条目和顺序。
search_list=("$keychain")
existing="$(security list-keychains -d user | sed -E 's/^[[:space:]]*"//; s/"[[:space:]]*$//')"
while IFS= read -r path; do
  [[ -n "$path" ]] && search_list+=("$path")
done <<< "$existing"

security create-keychain -p "$password" "$keychain"
printf 'MACOS_SIGNING_KEYCHAIN=%s\n' "$keychain" >> "${GITHUB_ENV:?}"
security list-keychains -d user -s "${search_list[@]}"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/signing.p12" -k "$keychain" -P "$MACOS_SIGNING_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$work/signing.pem"

# 自签身份也能签名。先确认默认搜索列表能找到证书和私钥，再由打包脚本核验实际签名。
identity="$(/usr/bin/openssl x509 -in "$work/signing.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d ':')"
if ! security find-identity -p codesigning | grep -Fi " $identity " >/dev/null; then
  echo "::error::构建机的钥匙串搜索列表中没有可用的 Codex Hub 签名身份"
  exit 1
fi
