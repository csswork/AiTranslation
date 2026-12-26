# PP-OCRv5 mobile 文字检测模型（第三方，勿手改）

来源：Hugging Face `PaddlePaddle/PP-OCRv5_mobile_det_onnx` 的 `inference.onnx`（PaddlePaddle，Apache-2.0，见 `LICENSE`），4,826,518 字节，
SHA-256 `a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d`。

只做**检测**：输入图片，输出每个像素是不是文字，用来量出每一行文字的位置。不识别内容，不联网，图片不离开本机。
预处理与后处理的参数取自同仓库的 `inference.yml`（长边 960、BGR、阈值 0.3 / 0.6、外扩 1.5），实现在 `src/offscreen/text-detect-core.mjs`。

Firefox 包不带这个目录。升级时整文件替换，同步本说明与 `test/text-detect.mjs` 里的哈希，并用 `tools/image-detect-eval` 的样图回放一遍。
