const {app}=require('electron'),path=require('node:path');
app.setPath('userData',process.env.NEURALFRAME_QA_FLOW_PROFILE || path.resolve(__dirname,'../../qa-output/artwork-profile'));
app.whenReady().then(()=>{
  const win=require('./qa-window.cjs')('neuralframe-artwork-preload.cjs');
  win.loadFile(path.resolve(__dirname,'../../src/ui-dist/index.html'));
});
app.on('window-all-closed',()=>app.quit());
