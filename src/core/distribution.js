'use strict';

// electron-builder omits the build block from the running app. Keep the
// runtime profile, taskbar identity and update policy in step with staging.
const appId = 'io.github.lxl2000927.neuralframe';
const previewProfile = 'NeuralFrame-Preview';
const previewName = 'NeuralFrame Preview';
const previewVersion = /^\d+\.\d+\.\d+-preview\.[1-9]\d*$/;
function isPreview(version, distribution) {
  return distribution?.channel === 'preview' || /^\d+\.\d+\.\d+-/.test(version);
}
function applicationId(version, distribution) {
  return appId + (isPreview(version, distribution) ? '.preview' : '');
}

module.exports = {applicationId, isPreview, previewProfile, previewName, previewVersion};
