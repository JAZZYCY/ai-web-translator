# Third-Party Open-Source Notices

AI Web Translator bundles unmodified open-source offline machine translation components under `offline/` so English-to-Simplified-Chinese translation works out of the box with zero network traffic or API keys.

## 1. Bergamot Translator (`@browsermt/bergamot-translator` 0.4.9)
- **Files**: `offline/bergamot-translator-worker.js`, `offline/bergamot-translator-worker.wasm`, `offline/translator-worker.js`
- **License**: Mozilla Public License 2.0 (MPL-2.0) — full text in [`offline/MPL-2.0.txt`](offline/MPL-2.0.txt)
- **Upstream Source**: https://github.com/browsermt/bergamot-translator/tree/8cc5d0495479c9ec56eafafd6bcd7fb5b929ca98

## 2. Mozilla Firefox Translations Model (`en -> zh-Hans`, v2.0)
- **Files**: `offline/model/model.enzh.intgemm.alphas.bin`, `offline/model/lex.50.50.enzh.s2t.bin`, `offline/model/srcvocab.enzh.spm`, `offline/model/trgvocab.enzh.spm`
- **License**: Mozilla Public License 2.0 (MPL-2.0) — full text in [`offline/MPL-2.0.txt`](offline/MPL-2.0.txt)
- **Upstream Training Pipeline**: https://github.com/mozilla/translations
- **Upstream Manifest & Checksums**: https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records?fromLang=en&toLang=zh-Hans&version=2.0

All bundled weights and binaries are distributed unmodified and verified by SHA-256 digests in [`package.py`](package.py).
