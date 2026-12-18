const {app,ipcMain}=require('electron'),path=require('path');
ipcMain.handle('qa-share-report',(_event,dir)=>require('../../src/core/diagnostics').shareReport({
 version:require('../../package.json').version,electron:process.versions.electron,platform:process.platform,
 manifest:{route:path.basename(dir)==='New'?'feeder':'native',game:{api:'dxgi',exe:path.join(dir,'game.exe')}},
 snapshot:{build:22631,adapters:[{name:'NVIDIA GeForce RTX 4070 Laptop GPU',kind:'discrete',driver:'32.0.1.1'}],
   hags:{effective:'enabled'},vcRuntime:{x64:'available',x86:'available'}},
 recoveryPending:false,
}));
ipcMain.handle('qa-validate-overlay',(_event,value)=>{
 try{return{ok:true,value:require('../../src/overlay-preferences').validate(value)};}
 catch(error){return{ok:false,error:error.message};}
});
app.setPath('userData',process.env.NEURALFRAME_QA_FLOW_PROFILE || path.resolve(__dirname,'../../qa-output/flow-profile'));
app.whenReady().then(()=>{
 const win=require('./qa-window.cjs')('neuralframe-flow-preload.cjs');
 require("../../src/core/window-state").bindRendererVisibility(win);
 win.loadFile(path.resolve(__dirname,'../../src/ui-dist/index.html'));});
app.on('window-all-closed',()=>app.quit());
