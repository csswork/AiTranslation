/** Stage a production package using only runtime files. No environment files or remote code. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export function prepareStorePackage(root, staging, target = 'chrome') {
  if (!['chrome', 'edge', 'firefox'].includes(target)) throw new Error('Unknown store target');
  const blocked = new Set(['tools', 'store-assets', 'scripts', 'i18n', 'test', 'docs', 'public', 'backend', 'node_modules']);
  const filter = (source) => {
    const name = path.basename(source);
    if (name === '.DS_Store') return false;
    if (name.startsWith('.') || blocked.has(name) || fs.lstatSync(source).isSymbolicLink()) {
      throw new Error(`Non-runtime file in package source: ${path.relative(root, source)}`);
    }
    return true;
  };
  fs.mkdirSync(staging, { recursive: true });
  for (const name of ['manifest.json', 'icons', 'src', '_locales']) {
    fs.cpSync(path.join(root, name), path.join(staging, name), { recursive: true, filter });
  }
  fs.copyFileSync(path.resolve(root, '../../LICENSE'), path.join(staging, 'LICENSE'));
  const manifestFile = path.join(staging, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  // The stores manage their own update URL. Production authentication never accepts localhost.
  delete manifest.update_url;
  manifest.host_permissions = manifest.host_permissions.filter((origin) => !origin.startsWith('http://localhost'));
  for (const script of manifest.content_scripts) {
    script.matches = script.matches.filter((origin) => !origin.startsWith('http://localhost'));
  }
  for (const resource of manifest.web_accessible_resources) {
    resource.matches = resource.matches.filter((origin) => !origin.startsWith('http://localhost'));
  }
  if (target === 'firefox') {
    // Firefox store revision; the initial 2.3.0 draft was replaced before publication.
    manifest.version += '.1';
    delete manifest.minimum_chrome_version;
    manifest.background = { scripts: ['src/background.js'], type: 'module' };
    manifest.permissions = manifest.permissions.filter((permission) => !['offscreen', 'tabCapture', 'sidePanel'].includes(permission));
    // Firefox 没有 chrome.sidePanel（它的侧边栏是 sidebar_action，另一套接口）：不装侧边栏，页面菜单里也不出现那一项
    delete manifest.side_panel;
    // 没有 offscreen 就做不了整份视频翻译：TikTok 的浮动按钮也不装
    manifest.content_scripts = manifest.content_scripts.filter((script) => !script.js.includes('src/content/tiktok.js'));
    // 没有 offscreen 也跑不了本机文字检测：图片翻译走按笔画勾形状的老办法，模型、运行库和 wasm 权限都不带
    for (const name of ['src/vendor/onnxruntime', 'src/vendor/pp-ocr', 'src/offscreen/text-detect.js', 'src/offscreen/text-detect-core.mjs', 'src/offscreen/text-detect-worker.mjs']) {
      fs.rmSync(path.join(staging, name), { recursive: true });
    }
    const offscreen = path.join(staging, 'src/offscreen/offscreen.html');
    fs.writeFileSync(offscreen, fs.readFileSync(offscreen, 'utf8').replace(/^.*src="text-detect\.js".*\n/m, ''));
    delete manifest.content_security_policy;
    manifest.browser_specific_settings = { gecko: {
      id: 'huaci@huaci.app',
      strict_min_version: '142.0',
      data_collection_permissions: { required: ['authenticationInfo', 'websiteContent'], optional: ['technicalAndInteraction'] },
    } };
    // Firefox observes the same-origin HTTPS callback and opens its own private callback page.
    delete manifest.web_accessible_resources;
  }
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
  const envFile = path.join(staging, 'src/lib/env.js');
  const marker = 'const packaged = false; // @store-package:';
  const env = fs.readFileSync(envFile, 'utf8');
  if (env.split(marker).length !== 2) throw new Error('Missing or ambiguous production package marker');
  fs.writeFileSync(envFile, env.replace(marker, 'const packaged = true; // @store-package:'));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const [target, staging] = process.argv.slice(2);
  if (!staging) throw new Error('Usage: prepare-store-package.mjs chrome|edge|firefox <staging-directory>');
  prepareStorePackage(root, staging, target);
}
