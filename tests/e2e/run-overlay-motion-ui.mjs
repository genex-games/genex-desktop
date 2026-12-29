/**
 * How a panel that opens from a button behaves under a real click, held as long as a person holds
 * one: the composer's context and usage panel, its permissions panel, a popover and a menu hung
 * from a Button, a dialog and the Publish dialog (`tests/fixtures/overlay-motion.tsx`). It fails
 * when a panel moves or changes size while it is in the page, is taken out and drawn anew, shows
 * again after it faded out, or stays in the page long after its close. Real pointer input in a
 * disposable Electron profile; no engine, account or network. Evidence:
 * .studio-dev/evidence/overlay-motion-<time>/report.json.
 */
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildDesignGallery } from "../../scripts/design-gallery.mjs";
import { fixtureElectronArgs, fixtureElectronEnv, resolveElectron } from "../../scripts/electron-runtime.mjs";
import { sourceIdentity } from "../../scripts/studio-dev/files.mjs";

const RUN_TIMEOUT_MS = 120_000;
/** How long a person holds a click: long enough for a button's press effect to show. */
const HOLD_MS = 120;
/** How long a panel gets to finish opening, and to finish closing, before the next step. */
const SETTLE_MS = 700;
/** At or above this a panel's place has moved (px). */
const MOVED_PX = 0.5;
/** A panel still in the page this long after its closing press outstayed its close (ms). */
const GONE_WITHIN_MS = 500;

const out = await buildDesignGallery();
const evidence = path.resolve(".studio-dev/evidence", `overlay-motion-${Date.now()}`);
await mkdir(evidence, { recursive: true });
const profile = await mkdtemp(path.join(os.tmpdir(), "genex-overlay-motion-"));
await build({
  entryPoints: ["tests/fixtures/overlay-motion.tsx"],
  outfile: path.join(out, "overlay-motion.js"),
  bundle: true,
  format: "esm",
  jsx: "automatic",
  platform: "browser",
  define: { "process.env.NODE_ENV": '"production"' },
});
await writeFile(
  path.join(out, "overlay-motion.html"),
  '<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="gallery.css"></head><body><div id="root" style="display:flex;height:860px"></div><script type="module" src="overlay-motion.js"></script></body></html>',
);
const boot = path.join(out, "overlay-motion.cjs");
await writeFile(
  boot,
  String.raw`
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs');
const {setTimeout:sleep}=require('node:timers/promises');
app.setPath('userData',${JSON.stringify(profile)});
const report={source:${JSON.stringify(sourceIdentity(process.cwd()))},profile:${JSON.stringify(profile)},providers:'synthetic',electron:process.versions.electron,cases:[],failures:[],errors:[]};
const fail=(name,detail)=>report.failures.push({name,detail});
app.whenReady().then(async()=>{
 // Shown, but parked off screen: a window that is never shown never draws a frame.
 const win=new BrowserWindow({width:640,height:900,show:false,focusable:false,skipTaskbar:true,x:-4000,y:0,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
 win.showInactive();
 const wc=win.webContents;
 wc.on('console-message',(event)=>{if(event.level==='error')report.errors.push(event.message)});
 try {
  await wc.loadFile(${JSON.stringify(path.join(out, "overlay-motion.html"))});
  const page=(code)=>wc.executeJavaScript('window.overlayMotion.'+code);
  await page('ready()');
  wc.debugger.attach('1.3');
  const mouse=(type,at)=>wc.debugger.sendCommand('Input.dispatchMouseEvent',{type,x:at.x,y:at.y,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1});
  // A click as a person makes one: the pointer arrives, presses, holds, and lets go.
  const click=async(at)=>{await mouse('mouseMoved',at);await mouse('mousePressed',at);await sleep(${HOLD_MS});await mouse('mouseReleased',at)};
  for(const motion of ['no-preference','reduce']) {
   await wc.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:motion}]});
   for(const name of await page('cases()')) {
    const id=JSON.stringify(name);
    await page('start('+id+')');
    await click(await page('openPoint('+id+')'));
    await sleep(${SETTLE_MS});
    const closeAt=await page('closePoint('+id+')');
    await page('closing()');
    await click(closeAt);
    await sleep(${SETTLE_MS});
    const result=await page('stop()');
    const title=motion+' '+name;
    report.cases.push({name:title,motion,...result});
    console.log(title+': '+result.frames+' frames, moved '+result.movedPx+' px, resized '+result.resizedPx+' px, drawn '+result.mounts+'x, came back for '+result.cameBackFrames+' frames, gone after '+result.goneAfterMs+' ms');
    if(!result.opened) fail(title+': the panel never opened',result);
    if(result.movedPx>=${MOVED_PX}) fail(title+': the panel moved while it was in the page',result.movedPx);
    if(result.resizedPx>=${MOVED_PX}) fail(title+': the panel changed size while it was in the page',result.resizedPx);
    if(result.mounts>1) fail(title+': the panel was taken out and drawn anew',result.mounts);
    if(result.cameBackFrames>0) fail(title+': the panel showed again after it had faded out',result.cameBackFrames);
    if(result.goneAfterMs===null||result.goneAfterMs>${GONE_WITHIN_MS}) fail(title+': the panel stayed in the page after its close',result.goneAfterMs);
    // The pointer leaves, so the next case starts with no button hovered.
    await mouse('mouseMoved',{x:4,y:4});
   }
  }
  fs.writeFileSync(${JSON.stringify(path.join(evidence, "overlays.png"))},(await wc.capturePage()).toPNG());
 } catch(error) { report.failure=error.stack; console.error(error); }
 if(report.errors.length) fail('renderer errors',report.errors);
 fs.writeFileSync(${JSON.stringify(path.join(evidence, "report.json"))},JSON.stringify(report,null,2));
 for(const failure of report.failures) console.error('FAIL '+failure.name+' '+JSON.stringify(failure.detail).slice(0,600));
 app.exit(report.failure||report.failures.length?1:0);
});`,
);
try {
  const child = spawn(resolveElectron(), fixtureElectronArgs([boot]), { env: fixtureElectronEnv(), stdio: "inherit" });
  const timer = setTimeout(() => child.kill("SIGKILL"), RUN_TIMEOUT_MS);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    if (code !== 0) throw new Error(`overlay motion check failed (${code}); see ${evidence}/report.json`);
    console.log(`PASS overlay motion; ${path.relative(process.cwd(), path.join(evidence, "report.json"))}`);
  } finally {
    clearTimeout(timer);
  }
} finally {
  await rm(profile, { recursive: true, force: true });
}
