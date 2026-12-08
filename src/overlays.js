'use strict';
// App-owned add-ons only. Never load imported native code in Electron, replace
// ReShade, change its global configuration, or edit the main app's payload.
const fs = require('./core/preview-fs').fs;
const path = require('node:path');
const crypto = require('node:crypto');
const { pathKey } = require('./core/path-key');
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const MAX_ADDON_BYTES = 64 * 1024 * 1024;

function installationId(directory, hash, platform = process.platform) {
  // Keep the original Windows IDs. A namespace on Linux also disambiguates a
  // lowercase directory from a mixed-case sibling's historical folded ID.
  return digest(platform === 'win32' ? directory.toLowerCase() + hash : 'posix\0' + directory + '\0' + hash);
}

function readAt(fd, length, position) {
  const data = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const count = fs.readSync(fd, data, read, length - read, position + read);
    if (!count) throw Error('Invalid Windows PE binary.');
    read += count;
  }
  return data;
}

function readNative(file, addon = true, includeBytes = addon) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Expected a regular Windows binary.');
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.size < 128) throw Error('Invalid Windows PE binary.');
    if (addon && opened.size > MAX_ADDON_BYTES) throw Error('ReShade add-ons must not exceed 64 MB.');
    // Game executables only need architecture/type checks. Read the DOS and
    // COFF headers (88 bytes total), never the whole EXE or its hash. Large
    // Unreal Shipping executables must not inherit the add-on import limit.
    const dos = readAt(fd, 64, 0);
    const offset = dos.readUInt32LE(0x3c);
    if (dos.readUInt16LE(0) !== 0x5a4d || offset < 64 || offset + 24 > opened.size) throw Error('Invalid Windows PE binary.');
    const coff = readAt(fd, 24, offset);
    if (coff.readUInt32LE(0) !== 0x4550) throw Error('Invalid Windows PE binary.');
    const machine = coff.readUInt16LE(4);
    const architecture = machine === 0x8664 ? 64 : machine === 0x14c ? 32 : 0;
    if (!architecture) throw Error('Only x64 and x86 Windows binaries are supported.');
    const dll = !!(coff.readUInt16LE(22) & 0x2000);
    if (addon && (!dll || path.extname(file).toLowerCase() !== `.addon${architecture}`)) throw Error('Choose a .addon64 or .addon32 DLL with matching architecture.');
    if (!addon && (dll || path.extname(file).toLowerCase() !== '.exe')) throw Error('Choose the game executable, not a DLL.');
    if (!includeBytes) return { architecture };
    // Only imported add-ons need their complete bytes and integrity hash.
    const data = readAt(fd, opened.size, 0);
    return { data, architecture, sha256: digest(data) };
  } finally {
    fs.closeSync(fd);
  }
}

function createOverlayLibrary(root, builtinFile, forbiddenRoots = [], platform = process.platform) {
  const base = path.resolve(root);
  const entries = path.join(base, 'entries');
  const records = path.join(base, 'installs');
  const inside = (parent, child) => { const rel = path.relative(parent, child); return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
  function directory(dir) {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.lstatSync(dir).isSymbolicLink() || pathKey(fs.realpathSync(dir)) !== pathKey(dir)) throw Error('Linked library directories are not allowed.');
  }
  function idCheck(id) { if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid overlay ID.'); }
  function readJson(file) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384) throw Error('Invalid overlay record.');
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }
  function customEntry(id) {
    idCheck(id);
    const entry = readJson(path.join(entries, `${id}.json`));
    if (!entry || entry.id !== id || entry.sha256 !== id || ![32, 64].includes(entry.architecture) ||
        typeof entry.name !== 'string' || !entry.name.trim() || typeof entry.description !== 'string' ||
        entry.ready !== true || (entry.builtin !== undefined && entry.builtin !== false)) throw Error('Invalid overlay record.');
    const file = path.join(entries, `${id}.addon${entry.architecture}`);
    return { ...entry, file };
  }
  function verifyCustom(entry) {
    if (readNative(entry.file).sha256 !== entry.id) throw Error('Overlay changed since import. Import it again.');
    return entry;
  }
  function builtin(includeBytes = true) {
    const entry = { id: 'builtin', name: 'NeuralFrame', builtin: true, architecture: 64,
      ready: false, sha256: null, file: builtinFile,
      description: 'Compact in-game panel for RenoDX, Feeder and ReShade. Keep NeuralFrame open and press the configured hotkey (F8 by default).' };
    try {
      const binary = readNative(builtinFile, true, includeBytes);
      return { ...entry, ready:true, sha256:binary.sha256 || null };
    } catch (error) {
      if (error.code !== 'ENOENT') entry.error = error.message;
      return entry;
    }
  }
  function resolve(id) { return id === 'builtin' ? builtin() : verifyCustom(customEntry(id)); }
  // Proton reads this non-secret pointer beside its own module. The token
  // stays in the desktop profile, even with independent Steam/XDG settings.
  const profile = path.dirname(base);
  const profileLocator = (id, file) => platform === 'linux' && id === 'builtin' ? file + '.profile' : null;
  const sameTarget = (a, b) => platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  function locatorExists(file) {
    let stat;
    try { stat = fs.lstatSync(file); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    if (!stat.isFile() || stat.size !== Buffer.byteLength(profile) || fs.readFileSync(file, 'utf8') !== profile)
      throw Error('The installed overlay profile pointer belongs to another profile or was modified.');
    return true;
  }
  function trackedLocator(record) {
    const locator = record.protonProfile && profileLocator('builtin', record.file);
    return locator && locatorExists(locator) ? locator : null;
  }
  function removeLocator(record) {
    const locator = trackedLocator(record);
    if (locator) fs.unlinkSync(locator);
  }
  function installation(recordId) {
    idCheck(recordId);
    const record = readJson(path.join(records, `${recordId}.json`));
    idCheck(record.sha256);
    if (!path.isAbsolute(record.directory) || ![32, 64].includes(record.architecture) ||
        (recordId !== installationId(record.directory, record.sha256, platform) && recordId !== digest(record.directory.toLowerCase() + record.sha256))) throw Error('Invalid installation record.');
    const filename = `dlss5-lab-overlay-${record.sha256.slice(0, 16)}.addon${record.architecture}`;
    return { ...record, id: recordId, file: path.join(record.directory, filename) };
  }
  function list() {
    directory(base); directory(entries); directory(records);
    const overlays = [builtin()];
    const errors = overlays[0].error ? [overlays[0].error] : [];
    for (const file of fs.readdirSync(entries).filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
      const id = file.slice(0, -5);
      try {
        const entry = customEntry(id);
        try {
          overlays.push(verifyCustom(entry));
        } catch (error) {
          overlays.push({ ...entry, ready:false });
          errors.push(error.message);
        }
      } catch (e) { errors.push(e.message); }
    }
    const installations = installedRecords(error => errors.push(error.message));
    return { overlays: overlays.map(({ file, ...entry }) => entry), installations, errors };
  }
  function installedRecords(onError) {
    try { fs.lstatSync(records); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    directory(records);
    const installations = [];
    for (const file of fs.readdirSync(records).filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
      try { installations.push(installation(file.slice(0, -5))); }
      catch (error) { if (!onError) throw error; onError(error); }
    }
    return installations;
  }
  function add(file) {
    const binary = readNative(file);
    directory(base); directory(entries);
    const id = binary.sha256;
    const target = path.join(entries, `${id}.addon${binary.architecture}`);
    const entry = { id, name: path.basename(file), description: 'Custom native ReShade add-on. Only install code from a developer you trust.', architecture: binary.architecture, sha256: id, ready: true };
    if (fs.existsSync(target)) {
      let matches = false;
      try { matches = readNative(target).sha256 === id; } catch (error) {
        if (error.code && error.code !== 'ENOENT') throw error;
      }
      if (!matches) {
        // The selected file was validated above and has this content address.
        // Repair our stored copy atomically, preserving existing install records.
        const temporary = path.join(entries, crypto.randomUUID() + '.tmp');
        fs.writeFileSync(temporary, binary.data, { flag:'wx' });
        try { fs.renameSync(temporary, target); }
        finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
      }
    } else {
      fs.writeFileSync(target, binary.data, { flag:'wx' });
    }
    const metadata = path.join(entries, `${id}.json`);
    let validMetadata = false;
    try {
      const current = customEntry(id);
      validMetadata = current.architecture === binary.architecture && current.sha256 === id;
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error;
    }
    if (!validMetadata) {
      // A failed first import can leave a partial record. Explicit reimport of
      // these verified bytes repairs only our metadata, never installed files.
      const temporary = path.join(entries, crypto.randomUUID() + '.tmp');
      const handle = fs.openSync(temporary, 'wx');
      try {
        try { fs.writeFileSync(handle, JSON.stringify(entry)); }
        finally { fs.closeSync(handle); }
        fs.renameSync(temporary, metadata);
      } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      }
    }
    return entry;
  }
  function remove(id) {
    const entry = customEntry(id);
    if (list().installations.some(i => i.overlayId === id)) throw Error('Remove this overlay from its test game first.');
    if (fs.existsSync(entry.file)) fs.unlinkSync(entry.file);
    fs.unlinkSync(path.join(entries, `${id}.json`));
  }
  function install(id, exe, knownArchitecture = null, expectedHash = null, deferRegistration = null) {
    const entry = resolve(id);
    if (!entry.ready) throw Error('Build the overlay add-on first.');
    const binary = readNative(entry.file);
    if (expectedHash && binary.sha256 !== expectedHash) throw Error('Overlay changed since import. Import it again.');
    const targetStat = fs.lstatSync(exe);
    if (!targetStat.isFile() || targetStat.isSymbolicLink()) throw Error('Expected a regular Windows executable.');
    const targetArchitecture = knownArchitecture === null
      ? readNative(exe, false).architecture
      : knownArchitecture;
    if (![32, 64].includes(targetArchitecture)) throw Error('Invalid executable architecture.');
    if (binary.architecture !== targetArchitecture) throw Error('Overlay and executable architectures do not match.');
    const targetDir = fs.realpathSync(path.dirname(exe));
    for (const forbidden of forbiddenRoots) if (inside(path.resolve(forbidden), targetDir)) throw Error('The main app and toolchain directories cannot be overlay targets.');
    const sameDirectory = list().installations.filter(record => sameTarget(record.directory, targetDir));
    if (sameDirectory.some(record => record.overlayId === id && record.sha256 !== binary.sha256 && fs.existsSync(record.file))) throw Error('Remove the previous test overlay before installing a new build.');
    const existing = sameDirectory.find(record => record.sha256 === binary.sha256);
    const recordId = existing?.id || installationId(targetDir, binary.sha256, platform);
    directory(base); directory(records);
    const recordFile = path.join(records, `${recordId}.json`);
    if (!existing && fs.existsSync(recordFile)) throw Error('Invalid installation record.');
    const destination = path.join(targetDir, `dlss5-lab-overlay-${binary.sha256.slice(0, 16)}.addon${binary.architecture}`);
    const record = existing ? readJson(recordFile) : { overlayId: id, name: entry.name, directory: targetDir, architecture: binary.architecture, sha256: binary.sha256 };
    const locator = profileLocator(record.protonProfile ? 'builtin' : id, destination);
    const newLocator = locator && !record.protonProfile;
    const writeLocator = newLocator || (locator && !locatorExists(locator));
    const writeAddon = !existing || !fs.existsSync(destination);
    if (!writeAddon && readNative(destination).sha256 !== binary.sha256) throw Error('Installed overlay was modified. Nothing was overwritten.');
    if (locator) record.protonProfile = true;
    const register = () => {
      if (!existing) return fs.writeFileSync(recordFile, JSON.stringify(record), {flag:'wx'});
      // Preserve a legacy receipt's public ID when adding its first locator.
      const temp = path.join(records, crypto.randomUUID()+'.tmp');
      try {
        fs.writeFileSync(temp, JSON.stringify(record), {flag:'wx'});
        fs.renameSync(temp, recordFile);
      } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    };
    let createdAddon = false, createdLocator = false;
    try {
      if (writeAddon) {
        fs.writeFileSync(destination, binary.data, {flag:'wx'});
        createdAddon = true;
      }
      if (writeLocator) {
        fs.writeFileSync(locator, profile, {flag:'wx', mode:0o600});
        createdLocator = true;
      }
      if (!existing || newLocator) {
        if (deferRegistration) deferRegistration(register); else register();
      }
    } catch (error) {
      if (createdLocator) fs.unlinkSync(locator);
      if (createdAddon && readNative(destination).sha256 === binary.sha256) fs.unlinkSync(destination);
      throw error;
    }
    return {...record, id:recordId, file:destination};
  }
  function uninstall(recordId) {
    const record = installation(recordId);
    let directory;
    try { directory = fs.realpathSync(record.directory); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      fs.unlinkSync(path.join(records, `${recordId}.json`));
      return;
    }
    if (pathKey(directory) !== pathKey(record.directory)) throw Error('Installation directory changed. Nothing was removed.');
    if (fs.existsSync(record.file)) {
      if (readNative(record.file).sha256 !== record.sha256) throw Error('Overlay was modified. Nothing was removed.');
    }
    removeLocator(record);
    if (fs.existsSync(record.file)) fs.unlinkSync(record.file);
    fs.unlinkSync(path.join(records, `${recordId}.json`));
  }
  function forgetMissing(recordId) {
    idCheck(recordId);
    if (!fs.existsSync(path.join(records, `${recordId}.json`))) return;
    const record = installation(recordId);
    try { fs.lstatSync(record.file); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (fs.existsSync(record.directory)) {
        if (pathKey(fs.realpathSync(record.directory)) !== pathKey(record.directory)) throw Error('Installation directory changed.');
        removeLocator(record);
      }
      fs.unlinkSync(path.join(records, `${recordId}.json`));
    }
  }
  return { list, installedRecords, add, remove, resolve, install, uninstall, forgetMissing, profileLocator, trackedLocator, builtinStatus: () => builtin(false) };
}
module.exports = { readNative, createOverlayLibrary, installationId };
