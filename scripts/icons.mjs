import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const buildDir = path.join(root, 'build');
const srcSvg = path.join(buildDir, 'icon.svg');
const outPng = path.join(buildDir, 'icon.png');
const outIcns = path.join(buildDir, 'icon.icns');
const markSvg = path.join(root, 'frontend', 'public', 'mark.svg');

if (!fs.existsSync(srcSvg)) {
  throw new Error(`未找到图标源文件：${srcSvg}`);
}

// 界面内 Logo（mark.svg）加上圆角矩形与细描边，App 图标（icon.svg）则保持满幅由 macOS 原生裁切
const rawSvg = fs.readFileSync(srcSvg, 'utf8');
const roundedMark = rawSvg.replace(
  '<rect x="0" y="0" width="1024" height="1024" fill="url(#bg)"/>',
  '<rect x="8" y="8" width="1008" height="1008" rx="224" fill="url(#bg)" stroke="rgba(30,58,95,0.16)" stroke-width="16"/>',
);
fs.mkdirSync(path.dirname(markSvg), { recursive: true });
fs.writeFileSync(markSvg, roundedMark, 'utf8');

// 使用 macOS 原生 qlmanage + sips + iconutil 逐尺寸矢量渲染满幅高清 .icns 与 1024px .png
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yueluo-icon-'));
try {
  const iconset = path.join(tmpDir, 'icon.iconset');
  fs.mkdirSync(iconset);
  const spec = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ];
  const uniqueSizes = [...new Set(spec.map(([, px]) => px))];
  const rendered = new Map();
  for (const px of uniqueSizes) {
    const dir = path.join(tmpDir, `r_${px}`);
    fs.mkdirSync(dir);
    execFileSync('qlmanage', ['-t', '-s', String(px), '-o', dir, srcSvg], { stdio: 'ignore' });
    const gen = path.join(dir, 'icon.svg.png');
    execFileSync('sips', ['-z', String(px), String(px), gen], { stdio: 'ignore' });
    rendered.set(px, gen);
  }
  for (const [name, px] of spec) {
    fs.copyFileSync(rendered.get(px), path.join(iconset, name));
  }
  // README 用带圆角展示的 mark.svg 渲染 1024px icon.png；macOS App 打包用的 icon.icns 使用满幅无缝底
  const pngDir = path.join(tmpDir, 'r_readme');
  fs.mkdirSync(pngDir);
  execFileSync('qlmanage', ['-t', '-s', '1024', '-o', pngDir, srcSvg], { stdio: 'ignore' });
  const pngGen = path.join(pngDir, 'icon.svg.png');
  execFileSync('sips', ['-z', '1024', '1024', pngGen], { stdio: 'ignore' });
  fs.copyFileSync(pngGen, outPng);

  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', outIcns], { stdio: 'inherit' });
  console.log('✓ 已重新生成满幅 build/icon.png、build/icon.icns 与 frontend/public/mark.svg');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
