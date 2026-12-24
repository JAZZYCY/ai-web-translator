"""Build desktop store and unpacked-test packages from the strict runtime allowlist."""
from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parent
manifest = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
version = manifest["version"]

assets = {
    "manifest.json",
    "LICENSE",
    manifest["background"]["service_worker"],
    manifest["action"]["default_popup"],
    "src/popup.js",
    "src/popup.css",
    "src/exporter.js",
    "_locales/zh_CN/messages.json",
    "_locales/en/messages.json",
    "docs/privacy.html",
    "docs/start.html",
    "docs/start.js",
    "docs/studio.html",
    "docs/studio.js",
    "使用前先看.txt",
    "offline/host.html",
    "offline/host.js",
    "offline/NOTICE.txt",
    "offline/MPL-2.0.txt",
    "offline/translator-worker.js",
    "offline/bergamot-translator-worker.js",
    "offline/bergamot-translator-worker.wasm",
}
assets.update(manifest["icons"].values())

models = {
    "model.enzh.intgemm.alphas.bin": "ce4486f728641a36269a245248dcb53405e76d96d9eba68dcb4172f29521e092",
    "srcvocab.enzh.spm": "bd9b65504acc6d9726dd281f7defc2adb7c2c22d0688fe2f84697de25197c8c5",
    "trgvocab.enzh.spm": "aded6993c36e440284d11cec3f6b8aef9c0e43188a772d80be342a713adf223d",
    "lex.50.50.enzh.s2t.bin": "4a5e5827788060f1d718a8132b69440929387514a045796e9b77f935db68c055",
}
for name, digest in models.items():
    asset = "offline/model/" + name
    if sha256((root / asset).read_bytes()).hexdigest() != digest:
        raise ValueError(f"Offline model checksum mismatch: {name}")
    assets.add(asset)

for script in manifest["content_scripts"]:
    assets.update(script["js"])
    assets.update(script["css"])

dist = root / "dist"
dist.mkdir(exist_ok=True)
package = dist / f"aiwt-{version}.zip"
with ZipFile(package.with_suffix(".tmp"), "w", ZIP_DEFLATED) as archive:
    for asset in sorted(assets):
        src_path = root / ("docs/使用前先看.txt" if asset == "使用前先看.txt" else asset)
        archive.write(src_path, asset)
package.with_suffix(".tmp").replace(package)

with ZipFile(package) as archive:
    assert set(archive.namelist()) == assets and archive.testzip() is None

for store in ("chrome", "edge"):
    copyfile(package, dist / f"aiwt-{version}-{store}.zip")

print(f"{len(assets)} runtime files per ZIP: {package.name}, aiwt-{version}-chrome.zip, aiwt-{version}-edge.zip")
