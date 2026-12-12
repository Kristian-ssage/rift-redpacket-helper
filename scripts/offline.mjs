// Package only Vite's production entry. Never scan the user's local data directory.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const entry = await readFile('dist/index.html', 'utf8');
const assets = async pattern => {
  const matches = [...entry.matchAll(pattern)];
  if (matches.length !== 1) throw new Error('Expected a single Vite entry per asset type');
  const [tag, file] = matches[0];
  if (basename(file) !== file) throw new Error('Unexpected asset path');
  return [tag, await readFile(join('dist', 'assets', file), 'utf8')];
};
const [script, js] = await assets(/<script type="module"[^>]* src="\/assets\/([^"]+\.js)"><\/script>/g);
const [link, css] = await assets(/<link rel="stylesheet"[^>]* href="\/assets\/([^"]+\.css)">/g);
if (/<(?:link|script)\b[^>]*(?:src|href)="(?!data:)/i.test(entry.replace(script, '').replace(link, '')) ||
    /<\/style/i.test(css)) {
  throw new Error('Unexpected dependency in offline build');
}
const html = entry.replace(script, () => '<script type="module">' +
  js.replace(/<\/script/gi, match => '<\\/' + match.slice(2)) + '</script>')
  .replace(link, () => '<style>' + css + '</style>');
await mkdir('data', { recursive: true });
const output = 'data/峡谷红包助手-离线版.html';
await writeFile(output, html);
console.log(output);
