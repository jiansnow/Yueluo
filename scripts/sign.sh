#!/bin/bash
set -euo pipefail
APP="$1"
FRAMEWORKS="$APP/Contents/Frameworks"
sign() { codesign --force --sign - --timestamp=none "$1" 2>>release/signing.log; }
sign "$APP/Contents/Resources/backend/.venv/bin/python3.13"
find "$APP/Contents/Resources/" -type f \( -name '*.node' -o -name '*.dylib' -o -name '*.so' \) -print0 |while IFS= read -r -d '' f; do sign "$f";done
for f in "$FRAMEWORKS/Electron Framework.framework/Versions/A"/{Helpers/*,Libraries/*.dylib} "$FRAMEWORKS/Squirrel.framework/Versions/A/Resources/ShipIt"; do if [[ -f "$f" ]];then sign "$f";fi; done
for f in "$FRAMEWORKS"/*.framework "$FRAMEWORKS"/*.app; do sign "$f";done
sign "$APP"
codesign --verify --deep --strict --verbose=1 "$APP"
