import { build, transform } from 'esbuild';
import { copyFile, readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const lib = 'node_modules/pdfjs-dist';
const online = process.argv.includes('--site');
const outdir = online?'dist/site':'dist';
const b64 = async file => (await readFile(file)).toString('base64');

async function converter() {
  const result = await build({
    entryPoints: ['src/office.worker.ts'], bundle: true, write: false, minify: true,
    format: 'iife', target: 'es2022', charset: 'utf8', legalComments: 'none'
  });
  const code = gzipSync(result.outputFiles[0].contents, {level:9}).toString('base64');
  const regular = await b64('src/fonts/Regular.ttf.gz'), bold = await b64('src/fonts/Bold.ttf.gz');
  if (online) {
    const parts = {'office-code':code,'font-regular':regular,'font-bold':bold};
    await Promise.all(Object.entries(parts).map(([id,content])=>writeFile(join(outdir,'lib',id+'.txt'),content)));
    return Object.keys(parts).map(id=>`<script id="${id}" type="application/octet-stream"></script>`).join('');
  }
  return `<script id="office-code" type="application/octet-stream">${code}</script>
<script id="font-regular" type="application/octet-stream">${regular}</script>
<script id="font-bold" type="application/octet-stream">${bold}</script>`;
}

async function assets() {
  const extra = {
    main: await b64(lib + '/build/pdf.min.mjs'),
    worker: await b64(lib + '/build/pdf.worker.min.mjs')
  };
  const notices = [
    'src/fonts/OFL.txt', lib + '/LICENSE',
    ...['lucide','reamkit','fflate','fast-xml-parser','fast-xml-builder','anynum','is-unsafe',
      'path-expression-matcher','strnum','xml-naming','@pdf-lib/upng','pako'].map(k=>'node_modules/'+k+'/LICENSE'),
    'node_modules/pdf-lib/LICENSE.md','node_modules/@pdf-lib/standard-fonts/LICENSE.md','node_modules/tslib/LICENSE.txt'
  ];
  for (const dir of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const file of (await readdir(join(lib, dir))).sort()) {
      const path = join(lib, dir, file);
      if (file.startsWith('LICENSE')) notices.push(path);
      else if (!file.includes('quickjs') && !file.endsWith('.js')) extra[file] = await b64(path);
    }
  }
  const licenses = await Promise.all(notices.map(async name => name + '\n' + await readFile(name, 'utf8')));
  const mit = await readFile('node_modules/fast-xml-parser/LICENSE','utf8');
  licenses.push('@nodable/entities\n'+mit.replace(/^Copyright.*$/m,'Copyright (c) Amit Gupta'));
  return { data: JSON.stringify(extra), licenses: licenses.join('\n\n').replace(/</g, '&lt;') };
}

async function bundle() {
  const expected=online?(await readFile('deploy/client.sha256','utf8')).trim():'';
  const version=online?(await readFile('server/channel.py','utf8')).match(/^CURRENT = '(\d+\.\d+\.\d+)'/m)?.[1]:'';
  if(online&&!version)throw Error('Windows 程序版本格式不正确');
  if(online&&!/^[a-f0-9]{64}$/.test(expected))throw Error('Windows 程序校验值格式不正确');
  const output = await build({
    define:{__PRINTER_SHA256__:JSON.stringify(expected),__PRINTER_VERSION__:JSON.stringify(version)},
    plugins:online?[{name:'authenticated-examples',setup(builder){
      builder.onResolve({filter:/^\.\/demo-samples\.ts$/},()=>({path:join(process.cwd(),'src','site-samples.ts')}));
    }}]:[],
    entryPoints: [online?'src/web.ts':'src/app.ts'], bundle: true, write: false, minify: true,
    format: 'iife', target: 'es2022', charset: 'utf8', legalComments: 'none',
    loader: { '.svg': 'text', '.pdf': 'base64', '.docx': 'base64', '.xlsx': 'base64', '.pptx': 'base64' }
  });
  const js = output.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replaceAll('\r\n','\n');
  const hash = createHash('sha256').update(js).digest('base64');
  const sheets = ['style','components','layout','tools'];
  if (online) sheets.push('web','library');
  const styles = await Promise.all(sheets.map(k=>readFile('src/'+k+'.css', 'utf8')));
  const css = (await transform(styles.join('\n'), {loader:'css', minify:true})).code;
  const icon = 'data:image/svg+xml;base64,' + await b64('src/art/brand.svg');
  return { js, hash, css, icon };
}

async function render() {
  const [{ data, licenses }, { js, hash, css, icon }, office] = await Promise.all([assets(), bundle(), converter()]);
  if (online) {
    await writeFile(join(outdir,'lib','pdf.json'),data);
    await copyFile('src/calibration.pdf',join(outdir,'lib','calibration.pdf'));
  }
  const csp = `default-src 'none'; script-src 'sha256-${hash}' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src blob: data:; connect-src ${online?"'self'":"'none'"}; worker-src blob:; font-src data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light"><meta name="referrer" content="no-referrer">
<title>集训队打印站 · SYUCT-ACM</title><link rel="icon" href="${icon}"><style>${css}</style></head>
<body><div id="app"></div><dialog id="modal" aria-labelledby="modal-title"></dialog>
<div id="toast" role="status" aria-live="polite"></div>
<noscript>请使用启用 JavaScript 的最新版浏览器打开打印站。</noscript>
${online?'':`<script id="assets" type="application/json">${data}</script>`}
${office}
<template id="licenses">${licenses}</template>
<script>${js}</script></body></html>`;
}

try {
  await mkdir(online?join(outdir,'lib'):outdir,{recursive:true});
  const html = await render();
  await writeFile(join(outdir,'index.html'), html);
  console.log(`Built ${outdir}/index.html (${(Buffer.byteLength(html)/1048576).toFixed(2)} MiB)`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
