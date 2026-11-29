import {execFileSync} from 'node:child_process';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import * as path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const DEFAULT_TAG = 'v4.7.10';
const DEFAULT_REPO = '.reference/coolify';
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const ICON_ENTRY = /^ {8}'([a-z0-9-]+)' => '(.*)',$/gm;

const rootPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const stylesPath = path.join(rootPath, 'src/styles/coolify');
const fontsPath = path.join(rootPath, 'public/assets/fonts');
const iconsPath = path.join(rootPath, 'src/views/vendor/icons.json');

const transforms = {
  'app.css': {
    change: 'Tailwind source detection limited to the views of this project',
    apply: css =>
      css
        .replace(
          '@import "tailwindcss";',
          '@import "tailwindcss" source(none);',
        )
        .replace(/^@source .*;\n/gm, ''),
  },
  'fonts.css': {
    change: 'font URLs point to /assets/fonts/',
    apply: css => css.replaceAll("url('../fonts/", "url('/assets/fonts/"),
  },
  'utilities.css': {change: null, apply: css => css},
};

function toChangeNotice(tag, change) {
  return `/* Modified by Coolify Companion from Coolify ${tag}: ${change}. Licensed under the Apache License 2.0, see LICENSE in this folder. */\n`;
}

function createReader(repo, tag) {
  return {
    read: file =>
      execFileSync('git', ['-C', repo, 'show', `${tag}:${file}`], {
        maxBuffer: GIT_MAX_BUFFER,
      }),
    list: dir =>
      execFileSync('git', ['-C', repo, 'ls-tree', '--name-only', tag, dir], {
        encoding: 'utf8',
      })
        .split('\n')
        .filter(Boolean),
  };
}

function syncStyles(reader, tag) {
  mkdirSync(stylesPath, {recursive: true});
  for (const [name, {change, apply}] of Object.entries(transforms)) {
    const css = reader.read(`resources/css/${name}`).toString('utf8');
    const notice = change ? toChangeNotice(tag, change) : '';
    writeFileSync(path.join(stylesPath, name), notice + apply(css));
  }
  writeFileSync(path.join(stylesPath, 'LICENSE'), reader.read('LICENSE'));
}

function syncFonts(reader) {
  rmSync(fontsPath, {recursive: true, force: true});
  mkdirSync(fontsPath, {recursive: true});
  const fonts = reader
    .list('resources/fonts/')
    .filter(file => file.endsWith('.woff2'));
  for (const font of fonts) {
    writeFileSync(path.join(fontsPath, path.basename(font)), reader.read(font));
  }
  return fonts.length;
}

function syncIcons(reader) {
  const source = reader
    .read('resources/views/components/reicon.blade.php')
    .toString('utf8');
  const icons = Object.fromEntries(
    [...source.matchAll(ICON_ENTRY)].map(([, name, svg]) => [name, svg]),
  );
  mkdirSync(path.dirname(iconsPath), {recursive: true});
  writeFileSync(iconsPath, `${JSON.stringify(icons, null, 2)}\n`);
  return Object.keys(icons).length;
}

function main() {
  const {values} = parseArgs({
    options: {
      tag: {type: 'string', default: DEFAULT_TAG},
      repo: {type: 'string', default: DEFAULT_REPO},
    },
  });
  const reader = createReader(path.resolve(rootPath, values.repo), values.tag);
  syncStyles(reader, values.tag);
  const fontCount = syncFonts(reader);
  const iconCount = syncIcons(reader);
  console.log(
    `Synced Coolify ${values.tag}: 3 stylesheets, ${fontCount} fonts, ${iconCount} icons.`,
  );
}

main();
