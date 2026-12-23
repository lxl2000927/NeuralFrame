'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const { crc32 } = require('node:zlib');
const publishFile = require('./publish-file');
const { DEFINITIONS, requiredPackageFiles } = require('./component-definitions');
const { safe, digest, fail } = require('./component-library');

const MAX_ENTRIES = 4096;
const MAX_UNPACKED_BYTES = 1024 ** 3;

// Validate the entire directory before opening output files. Never materialize
// links, inherit archive permissions or write through an existing hard link.
async function unpack(archive, destination, signal) {
  signal?.throwIfAborted();
  const zip = await require('yauzl').openPromise(archive, { autoClose: false });
  const paths = new Map();
  const entries = [];
  let bytes = 0;
  try {
    if (zip.entryCount > MAX_ENTRIES) throw fail('组件解压大小超过限制');
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      const relative = entry.fileName.replace(/\/$/, '');
      safe(destination, relative);
      const fileType = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (fileType === 0xa000) throw fail('组件压缩包不能包含符号链接');
      if (fileType && fileType !== 0x4000 && fileType !== 0x8000) throw fail('不支持的组件文件类型');
      if (entry.isEncrypted()) throw fail('不支持加密的组件压缩包');
      if (relative.split('/').some(part => /[. ]$|[\x00-\x1f]|^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(part)))
        throw fail('无效的组件路径');
      const directory = entry.fileName.endsWith('/') || fileType === 0x4000 ||
        (!fileType && !!(entry.externalFileAttributes & 0x10));
      if (directory && entry.uncompressedSize) throw fail('组件目录项无效');
      const key = relative.toLowerCase();
      if (paths.has(key)) throw fail('组件压缩包包含重复路径');
      paths.set(key, directory);
      bytes += entry.uncompressedSize;
      if (paths.size > MAX_ENTRIES || bytes > MAX_UNPACKED_BYTES) throw fail('组件解压大小超过限制');
      entries.push({entry, relative, directory});
    }
    // A file cannot also be a directory, even when the child appears first.
    for (const key of paths.keys()) {
      for (let i = key.indexOf('/'); i !== -1; i = key.indexOf('/', i + 1)) {
        if (paths.get(key.slice(0, i)) === false) throw fail('组件压缩包的文件与目录冲突');
      }
    }
    for (const {entry, relative, directory} of entries) {
      signal?.throwIfAborted();
      const destinationFile = safe(destination, relative);
      await fs.promises.mkdir(directory ? destinationFile : path.dirname(destinationFile), {recursive:true});
      if (directory) continue;
      const temporary = path.join(path.dirname(destinationFile), '.' + randomUUID() + '.part');
      const input = await zip.openReadStreamPromise(entry);
      let crc = 0, created = false;
      const output = fs.createWriteStream(temporary, {flags:'wx'});
      output.once('open', () => { created = true; });
      try {
        await pipeline(input, async function* (chunks) {
          for await (const chunk of chunks) {
            crc = crc32(chunk, crc);
            yield chunk;
          }
        }, output, {signal});
        signal?.throwIfAborted();
        if (crc !== entry.crc32) throw fail('组件文件 CRC 校验失败');
        await publishFile(temporary, safe(destination, relative));
      } catch (error) {
        if (created) await fs.promises.unlink(temporary).catch(() => {});
        throw error;
      }
    }
  } finally {
    zip.close();
  }
}

function filesIn(root) {
  const files = [];
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const relative = path.relative(root, path.join(directory, entry.name));
      const file = safe(root, relative);
      if (entry.isSymbolicLink()) throw fail('不能导入符号链接');
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) files.push(file);
    }
  }
  visit(root);
  return files;
}

async function mapFiles(root, component) {
  const definition = DEFINITIONS[component];
  const files = filesIn(root);
  if (component === 'optiscaler') {
    if (!files.some(file => /^OptiScaler\.dll$/i.test(path.basename(file)))) throw fail('未找到 OptiScaler.dll');
    return Object.fromEntries(files
      .filter(file => /\.(dll|ini|txt|md)$/i.test(file))
      .map(file => [path.relative(root, file), file]));
  }
  if (!definition?.files.length) throw fail('该组件需要通过配套包或组件发布记录入库');

  const byName = new Map();
  const byRel = new Map();
  for (const file of files) {
    const key = path.basename(file).toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(file);
    const rel = path.relative(root, file).split(path.sep).join('/').toLowerCase();
    byRel.set(rel, file);
  }
  const required = requiredPackageFiles(component, [...byName.keys()]);
  const result = {};
  for (const name of [...required, ...(definition.optionalFiles || [])]) {
    if (name.includes('/')) {
      const target = name.toLowerCase();
      const matched = [];
      for (const [rel, file] of byRel.entries()) {
        if (rel === target || rel.endsWith('/' + target)) matched.push(file);
      }
      if (!matched.length) continue;
      if (matched.length > 1) {
        const firstHash = await digest(matched[0]);
        for (const duplicate of matched.slice(1)) {
          if (await digest(duplicate) !== firstHash) throw fail('组件包内存在多个不同版本：' + name);
        }
      }
      result[name] = matched[0];
      continue;
    }
    const matches = byName.get(name.toLowerCase());
    if (!matches) {
      if (required.includes(name)) throw fail('组件包缺少：' + name);
      continue;
    }
    if (matches.length > 1) {
      const firstHash = await digest(matches[0]);
      for (const duplicate of matches.slice(1)) {
        if (await digest(duplicate) !== firstHash) throw fail('组件包内存在多个不同版本：' + name);
      }
    }
    result[name] = matches[0];
  }
  return result;
}

module.exports = { unpack, mapFiles, filesIn };
