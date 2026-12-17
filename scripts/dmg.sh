#!/bin/bash
set -euo pipefail
cd release
image="Yueluo-1.0.0-mac-arm64.dmg"
stage=$(mktemp -d "$PWD/dmg.XXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir "$stage/contents"
ditto "mac-arm64/阅络 · 结构化阅读.app" "$stage/contents/阅络 · 结构化阅读.app"
ln -s /Applications "$stage/contents/Applications"
echo "阅络 · 结构化阅读 V1.0.0
让阅读形成脉络，让笔记回到原文。

适用于 Apple 芯片 Mac。把阅络拖入 Applications，再从应用程序打开。
本包仅作本机临时签名，未经 Apple 公证。请核实来源后安装。" > "$stage/contents/安装说明.txt"
hdiutil makehybrid -quiet -hfs -hfs-volume-name '阅络 1.0.0' -o "$stage/hfs.dmg" "$stage/contents"
(cd "$stage" && python3 ../../scripts/format_hfs.py)
hdiutil convert "$stage/hfs.dmg" -format UDZO -o "$stage/$image" -quiet
hdiutil verify "$stage/$image" -quiet
mv "$stage/$image" "$image"
shasum -a 256 "$image" > "$image.sha256"
