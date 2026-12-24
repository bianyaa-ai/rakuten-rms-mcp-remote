import {chromium} from 'playwright-core';
import {createInterface} from 'node:readline/promises';
import {runPointReadWorker} from './windows-read.js';
const base=process.env.POINT_BRIDGE_URL,token=process.env.POINT_BRIDGE_TOKEN,shop=process.env.POINT_SHOP;
if(process.env.POINT_READ_APPROVED!=='1'||process.env.POINT_READ_ENABLED!=='1'||!base||!token||token.length<32||!shop||!base.startsWith('https://'))throw new Error('ポイント専用Worker未設定');
if(new URL(base).pathname!=='/'||new URL(base).search||new URL(base).hash)throw new Error('POINT_BRIDGE_URL must be HTTPS origin');
const browser=await chromium.launch({channel:'chrome',headless:false});
try{
 const context=await browser.newContext({acceptDownloads:false});
 const page=await context.newPage();
 await page.goto('https://glogin.rms.rakuten.co.jp/');
 const rl=createInterface({input:process.stdin,output:process.stdout});
 try{await rl.question('ポイント専用ChromeでRMSにログイン後Enter（既存RPPはそのまま）: ');}finally{rl.close();}
 const main=await context.newPage();
 await main.goto('https://mainmenu.rms.rakuten.co.jp/');
 if(await main.getByText(shop,{exact:true}).count()!==1)throw new Error('店舗確認失敗');
 await main.close();
 await runPointReadWorker(context,base.replace(/\/$/,''),token,shop);
}finally{await browser.close();}
