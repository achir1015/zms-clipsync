#!/bin/bash
# 把線上版網頁（專案根目錄）複製到 apps/ios/web，版本號跟著 cs/__init__.py 的 APP_VERSION，再產生 Xcode 專案。
# 在 Mac 上執行：bash apps/ios/sync.sh
set -e
cd "$(dirname "$0")"
python3 -c "import sys; sys.path.insert(0, '../../tools'); import build_windows as b; b.make_site('$(pwd)/web')"
V=$(python3 -c 'import re;print(re.search(r"APP_VERSION\s*=\s*\"([^\"]+)\"", open("../../cs/__init__.py", encoding="utf-8").read()).group(1))')
# 版本號：1.2.3 → build 10203（每次都要比上一次大）
B=$(python3 -c "a,b,c=(int(x) for x in '$V'.split('.'));print(a*10000+b*100+c)")
sed -i '' "s/MARKETING_VERSION: \".*\"/MARKETING_VERSION: \"$V\"/; s/CURRENT_PROJECT_VERSION: \".*\"/CURRENT_PROJECT_VERSION: \"$B\"/" project.yml
XG=$(command -v xcodegen || echo /usr/local/bin/xcodegen)
"$XG" generate --quiet
echo "web ok, version $V ($B)"
