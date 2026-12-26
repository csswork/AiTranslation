# ONNX Runtime Web（第三方，勿手改）

来源：npm `onnxruntime-web@1.31.1`（Microsoft，MIT，见 `LICENSE`）。只供图片翻译在本机找文字位置：`src/offscreen/text-detect-worker.mjs`。

保留的文件（均为 npm 包 `dist/` 原文件）：

| 文件 | 说明 | SHA-256（base64） |
| --- | --- | --- |
| `ort.wasm.mjs` | 未压缩的 wasm 版主体 | `fymTGHQg/hBdk7hYf5pnJRTDrP6rk0SFN39xrx43Zu8=` |
| `ort-wasm-simd-threaded.mjs` | wasm 加载器 | `MO0LXNEYLt6TH+pEivtWfU3HBeyVevCfEIor5fdw2sM=` |
| `ort-wasm-simd-threaded.wasm` | 运行库本体（约 15 MB，压缩后约 3.8 MB） | `S4hMIDsPpI0Fe+MzLGVRP/hao8W93WlGrMD6t+zaAB0=` |

- 主体用未压缩的 `ort.wasm.mjs`，不要换成 `*.min.mjs`：Chrome 商店曾以代码可读性拒审过 pdf.js 的压缩文件。
- `ort-wasm-simd-threaded.mjs` 是上游用 Closure 压缩过的（约 60 行），npm 包里没有未压缩的版本。提交商店时如果因它被问到，在审核说明里给出 npm 包名、版本与哈希。
- 文件里没有远程代码：模型与 wasm 都从安装包读取，唯一的网址是报错文字里的说明链接。
- 固定单线程运行（`numThreads = 1`），不需要跨源隔离。
- Firefox 包不带这个目录（没有 offscreen 文档），打包时去掉。

升级：下载同版本的这三个文件整体替换，核对 npm / jsDelivr 公布的哈希，同步本说明与 `test/text-detect.mjs` 里的哈希。
