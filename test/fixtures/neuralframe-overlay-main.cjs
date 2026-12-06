'use strict';
const { app, BrowserWindow } = require('electron');
const startBridge = require('../../src/overlay-bridge');
const preferences = require('../../src/overlay-preferences');

const userData = process.env.NEURALFRAME_QA_FLOW_PROFILE;
app.setPath('userData', userData);
app.whenReady().then(async () => {
  preferences.save(userData, {theme:'purple'});
  await startBridge({BrowserWindow, userData, safeGraphics:process.env.NEURALFRAME_QA_SAFE_GRAPHICS === '1'});
}).catch(error => { console.error(error); app.exit(1); });
app.on('window-all-closed', () => app.quit());
