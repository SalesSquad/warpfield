import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {readFile} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import {chromium} from "playwright";
const chrome = process.env.WARPFIELD_CHROME;
const children=[];
let browser;
async function serve(port){
  const origin=`http://127.0.0.1:${port}`;
  const child=spawn("npm",["run","dev","--","--host","127.0.0.1","--port",String(port),"--strictPort"],{
    cwd:new URL("../",import.meta.url),
    env:{PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR},
    detached:true,stdio:["ignore","ignore","inherit"]
  });
  children.push(child);
  for(let i=0;i<200;i++){
    if(child.exitCode!==null) throw Error("Warpfield exited: "+child.exitCode);
    try{if((await fetch(origin)).ok)return origin}catch{}
    await delay(50);
  }
  throw Error("Warpfield did not start");
}
try {
  const origin=await serve(Number(process.env.WARPFIELD_SMOKE_PORT ?? 48202));
  browser=await chromium.launch({executablePath:chrome,args:["--no-sandbox","--enable-unsafe-swiftshader"]});
  const ctx=await browser.newContext({viewport:{width:393,height:852},acceptDownloads:true});
  const unexpected=[];
  let posts=0;
  await ctx.route("**/*",async route=>{
    const url=new URL(route.request().url());
    if(["blob:","data:"].includes(url.protocol)) return route.continue();
    if(origin!==url.origin){
      const platformAsset = url.href==="https://grok.com/grok-app-builder/extensions.js";
      if(!platformAsset)unexpected.push(url.href);
      return route.abort();
    }
    if(route.request().method()==="POST"){
      posts++;
      return route.fulfill({status:503,body:"Synthetic unavailable"});
    }
    await route.continue();
  });
  const page=await ctx.newPage();
  const errors=[];
  page.on("pageerror",error=>errors.push(String(error)));
  page.setDefaultTimeout(23000);
  const fixture = {
    x: 0.3, y: 0.2,
    samples: [{ x: 0, y: 0, mood: "amber" }, { x: 0.3, y: 0.2, mood: "ice" }],
    places: [{ id: "fixture-0", sector: "Test sector", line: "A synthetic sector.", mood: "ice", x: 0.3, y: 0.2 }],
    entry: "Synthetic log.",
  };
  await ctx.addInitScript((chart) => {
    if (!localStorage.getItem("warpfield-chart-v1")) {
      localStorage.setItem("warpfield-chart-v1", JSON.stringify(chart));
    }
  }, fixture);
  await page.goto(origin);
  await page.getByRole("button",{name:"Chart",exact:true}).click();
  await page.getByRole("img",{name:"Course you flew"}).locator(".chart-here").waitFor({state:"attached"});
  const [download]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"Download chart",exact:true}).click()]);
  assert.equal(download.suggestedFilename(),"warpfield-flight-chart.json");
  const out=JSON.parse(await readFile(await download.path(),"utf8"));
  assert.equal(out.schema,"warpfield.flight-chart/v1");
  assert.deepEqual(out.samples.slice(0, fixture.samples.length), fixture.samples);
  assert.equal(out.places[0]?.sector, fixture.places[0].sector);
  assert.equal(out.entry, fixture.entry);
  assert.ok(out.samples.every(s=>Number.isFinite(s.x)&&Number.isFinite(s.y)));
  assert.ok(out.samples.some(s=>s.x!==0||s.y!==0));
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem("warpfield-chart-v1")??"{}").samples?.length>=1);
  await page.reload();
  await page.getByRole("button",{name:"Chart",exact:true}).click();
  await page.getByRole("button",{name:"Download chart",exact:true}).waitFor();
  assert.ok(await page.getByRole("button",{name:"Download chart",exact:true}).isEnabled());
  assert.equal(posts,0);
  console.log("PASS Warpfield: native chart JSON download preserves saved coordinates, named sector and log; reload retains chart; zero POST");
  assert.deepEqual(errors,[]);
  assert.deepEqual(unexpected,[]);
} finally{
  await browser?.close();
  for(const child of children){try{process.kill(-child.pid,"SIGTERM")}catch{}}
}
