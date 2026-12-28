// node probes/render-live.mjs http://127.0.0.1:<isolated-port>   TEST_TOKEN=...
// Run against an isolated gateway. Use the actual shell, WS and EventSource handler with synthetic session snapshots.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || '../../../.tools/pw/node_modules/playwright-core')
const base = new URL(process.argv[2])
assert.equal(base.hostname, '127.0.0.1')
assert(process.env.TEST_TOKEN)
const browser = await chromium.launch({channel: process.env.CHROME_CHANNEL || 'chrome'})
try {
  const page = await browser.newPage({serviceWorkers:'block',viewport:{width:1360,height:850}})
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('console',msg=>{if(msg.type()==='error' && /plugin crashed|ReferenceError|TypeError/i.test(msg.text())) errors.push(msg.text())})
  page.on('pageerror', e => {errors.push(e.message); console.error(e.stack?.slice(0,500))})
  const a = '11111111-1111-4111-8111-111111111111'
  const b = '22222222-2222-4222-8222-222222222222'
  const now = Date.now()
  const sessions = [a,b].map(id=>({id,file:id+'.jsonl',state:'busy',project:'test',projectLabel:id===b?'Other':'Demo',projectScope:'project',title:id,createdAt:now,mtime:now}))
  const history = Array.from({length:80},(_,i)=>({sid:'m'+i,role:i%2?'assistant':'user',timestamp:now-200000+i,blocks:[{kind:'text',text:'entry '+i+' **history**'}]}))
  const sample = '见 https://example.org/test. $x+1$ [目录](floria:dir/src) ' +
    '"https://example.org/a?x=1&y=2" <https://example.org/x> [文件](src/a%20b.ts#L3-5) ' +
    '[对话](floria:session/'+b+') `https://ignored.org` [https://label.org](https://target.org) `[源码](floria:dir/code)` '
  const refs = [
    '[引用](floria:quote/reply/23?title=chat&body=hello)',
    '[插件](floria:plugin/test-plugin)', '[技能](floria:skill/test-skill)',
    '[页](floria:quote/pdf/doc%20%23.pdf?p0=7&p1=9&body=abc)',
    '[附件](file-cache/'+a+'/a%20b%23%25.pdf)',
    '[文档](manual.pdf#p8-9)',
  ]
  const draft = sample + '\n\n' + refs.join(' ') + ' '
  const blocks = ['# 标题 [标题档](h.ts)', '', '- [x] [任务](floria:dir/tasks)', '', '> [引文](floria:dir/q)', '',
    '    [缩进代码](floria:dir/no)', '', '~~~md', '[围栏](floria:dir/no)', '~~~', '',
    '| A | B |','| --- | --- |','| [表格](floria:dir/table) | **ok** |','','end'].join('\n')
  history[78].blocks[0].text=blocks
  const user = {sid:'u',role:'user',timestamp:now-1000,blocks:[{kind:'text',text:draft}]}
  const context = {usedTokens:200, contextWindow:1000, breakdown:{user:200}}
  const usage = {total:1000,turns:[{input:400, output:600}]}
  await page.route('**/gateway/sessions?*',r=>r.fulfill({json:{sessions}}))
  await page.route(/\/gateway\/sessions$/,r=>r.fulfill({json:{sessions}}))
  let hold = null
  await page.route('**/gateway/session?*',r=>{
    const id = new URL(r.request().url()).searchParams.get('id')
    if (hold && id===b) { const deliver=hold; hold=null; deliver(r); return }
    return r.fulfill({json:{file:id+'.jsonl',messages:id===a?[...history,user]:[{...user,blocks:[{kind:'text',text:'second\n\n[嵌套](nested.ts#L48)'}]}],deltaSeq:10,context,usage}})
  })
  await page.addInitScript(()=>{
    const send = WebSocket.prototype.send
    WebSocket.prototype.send = function(data) {
      if (typeof data==='string' && data.startsWith('{') && JSON.parse(data).type==='send') {
        window.sent = JSON.parse(data)
        return
      }
      return send.call(this,data)
    }
    const ES = window.EventSource
    window.EventSource = class extends ES {
      constructor(...args){super(...args); window.gatewayEvents=this; window.replay = data=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(data)}))}
    }
  })
  if(process.env.PUBLIC_DIR) {
    const {resolve}=require('node:path')
    for(const path of ['app.js','cm6/floria-cm6.iife.js']) await page.route('**/'+path+'?*',r=>r.fulfill({path:resolve(process.env.PUBLIC_DIR,path)}))
  }
  const pdfPage = await browser.newPage()
  await pdfPage.setContent(Array.from({length:10},(_,i)=>'<h1 style="break-after:page">Page '+(i+1)+'</h1>').join(''))
  const pdf = await pdfPage.pdf({format:'A4'})
  await pdfPage.close()
  if (process.env.RENDER_TEST_ROOT) {
    const {mkdirSync,writeFileSync} = require('node:fs')
    const {join,dirname} = require('node:path')
    mkdirSync(join(process.env.RENDER_TEST_ROOT,'Demo/table'),{recursive:true})
    mkdirSync(join(process.env.RENDER_TEST_ROOT,'Other/table'),{recursive:true})
    mkdirSync(join(process.env.RENDER_TEST_ROOT,'Demo/src'),{recursive:true})
    for(const file of ['Demo/doc #.pdf','Demo/manual.pdf','.claude/file-cache/'+a+'/a b#%.pdf']) {
      const path = join(process.env.RENDER_TEST_ROOT,file)
      mkdirSync(dirname(path),{recursive:true})
      writeFileSync(path,pdf,{flag:'wx'})
    }
  } else await page.route(/\/gateway\/(raw\?|file-cache\/)/,r=>r.fulfill({contentType:'application/pdf',body:pdf}))
  await page.route('**/gateway/plugins',r=>r.fulfill({json:{plugins:{personal:[{n:'test-plugin',desc:'plugin description'}]},skills:{personal:[{n:'test-skill',desc:'skill description'}]}}}))
  page.on('response',r=>{if(/\/gateway\/(raw\?|file-cache\/)/.test(r.url()))console.log('resource',r.status(),r.url())})
  await page.goto(base.origin+'/session/'+a+'?token='+encodeURIComponent(process.env.TEST_TOKEN))
  await page.waitForFunction(()=>window.replay && document.querySelector('#messages .done-live'))
  const editor = page.locator('#cm-host .cm-content')
  await editor.click()
  await page.keyboard.insertText(draft)
  await page.evaluate(async()=>{
    await document.fonts.ready
    await Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{})))
  })
  // 独立便携根内的模拟 CLI 通过真实 /clients → SSE 驱动底栏与流式预览。
  if (process.env.RENDER_TEST_ROOT) {
    await page.waitForFunction(()=>window.gatewayEvents.readyState===1)
    const cli = new WebSocket(base.origin.replace('http:','ws:')+'/clients?session='+a+'&token='+encodeURIComponent(process.env.TEST_TOKEN))
    try {
      await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('CLI registration timeout')),6000)
        cli.onmessage=e=>{if(JSON.parse(e.data).type==='registered'){clearTimeout(timer);resolve()}}
      })
      cli.send(JSON.stringify({type:'usage-state',context:{...context,usedTokens:610},usage}))
      cli.send(JSON.stringify({type:'stream-text',text:'wire-preview'}))
      await page.waitForFunction(()=>document.querySelector('.think-stream')?.textContent==='wire-preview')
      await page.locator('#ctx-btn').click()
      await page.locator('#ctx-panel').getByText(/610/).first().waitFor()
      await page.locator('#ctx-btn').click()
      cli.send(JSON.stringify({type:'usage-state',context,usage}))
      cli.send(JSON.stringify({type:'stream-text',text:''}))
      await page.waitForFunction(()=>!document.querySelector('.think-stream'))
      console.log('WS → SSE → DOM passed')
    } finally { cli.close() }
  }
  const metrics = await page.evaluate(({a,b,context,usage,now})=>{
    const $ = s=>document.querySelector(s)
    const send = (type,params)=>window.replay({type,session:a,...params})
    const observe = sel=>{
      const mo = new MutationObserver(()=>{})
      mo.observe($(sel),{childList:true,subtree:true})
      return ()=>mo.takeRecords().length
    }
    const out = {url:!!$('#cm-host .cm-autolink-widget'), math:!!$('#cm-host .cm-mspec-math'), chip:!!$('#cm-host .mention'),msgUrl:$('#messages [data-m="80"] a')?.getAttribute('href')}
    const msg = '#messages [data-m="80"] '
    const hrefs = s => [...document.querySelectorAll(s)].map(e=>e.getAttribute('href'))
    out.urls = hrefs('#cm-host .cm-autolink-widget')
    out.bubbleUrls = hrefs(msg+'a')
    out.dirs = document.querySelectorAll('#cm-host .mention:not(.ref)').length
    out.file = $('#cm-host .cm-file-link .mention')?.title
    out.bubbleFile = $(msg+'[data-mptype="file"]')?.title
    out.chipMatch = [...document.querySelectorAll('#cm-host .mention')].map(n=>[n.textContent,n.title])
    out.bubbleChips = [...document.querySelectorAll(msg+'.mention-chip')].map(n=>[n.textContent,n.title])
    const meters = ['#ctx-btn','#ctx-panel','#usage-btn','#usage-panel'].map(observe)
    const start = performance.now()
    for(let i=0;i<100;i++) send('usage-state',{context:{...context,usedTokens:200+i%4},usage})
    out.meterMs = +(performance.now()-start).toFixed(2)
    out.writes=meters.map(f=>f())
    $('#ctx-btn').click()
    out.panel = $('#ctx-panel').textContent.includes('203')
    $('#ctx-btn').click()
    $('#usage-btn').click()
    out.usage = !!$('#usage-panel').textContent
    $('#usage-btn').click()
    send('stream-text',{text:'draft'})
    const stream=observe('.think-stream')
    for(let i=0;i<100;i++) send('stream-text',{text:'draft'})
    send('stream-text',{session:b,text:'other'})
    out.streamWrites=stream()
    out.stream=$('.think-stream').textContent
    const row=$('.think-state')
    send('spinner-state',{label:'检查'})
    send('compact-state',{active:true})
    const compact=row.dataset.mode
    send('compact-state',{active:false})
    out.status=compact==='compact' && row.isConnected && row.textContent.includes('检查') && $('.think-stream').textContent==='draft'
    const first=$('#messages [data-m="0"]')
    const sc=$('#chat-scroll')
    sc.dispatchEvent(new WheelEvent('wheel',{deltaY:-200,bubbles:true}))
    sc.style.scrollBehavior="auto"
    sc.scrollTop=120
    const before=sc.scrollTop
    out.before=before
    const delta=(seq,text,stopReason=null)=>send('session-delta',{seq,anchorSid:'u',messages:[{role:'assistant',timestamp:now,sid:'tail',blocks:[{kind:'text',text}],stopReason}]})
    delta(11,'alpha')
    out.afterFirst=sc.scrollTop
    out.firstRetained=first.isConnected
    $('.done-live').open=false
    delta(12,'bravo')
    delta(12,'wrong')
    out.replaced=$('.done-live').textContent.includes('bravo')
    out.foldClosed=!$('.done-live').open
    send('stream-text',{text:''})
    delta(13,'final','end_turn')
    out.scrollDelta=sc.scrollTop-before
    out.finalRetained=first.isConnected
    out.done=!$('.done-live')&&!$('.think-stream')&&$('#messages').textContent.includes('final')
    return out
  },{a,b,context,usage,now})
  await page.route('**/gateway/file-history?*',r=>r.fulfill({json:{ok:true,rounds:[],content:Array.from({length:110},(_,i)=>'line '+(i+1)).join('\n')}}))
  await page.locator('#cm-host .cm-file-link').first().click()
  await page.frameLocator('iframe[src*="EditCard"]').locator('.ec-fline').first().waitFor()
  await page.locator('#messages [data-m="80"] .m-session').click()
  await page.frameLocator('iframe[src*="SubagentCard"]').getByText('second',{exact:true}).first().waitFor()
  assert(page.url().includes(a))
  const transcript = page.frameLocator('iframe[src*="SubagentCard"]:visible')
  assert.equal(await transcript.locator('.sc-compose').isVisible(),false)
  const nested = page.waitForRequest(r=>r.url().includes('/gateway/file-history?') && r.url().includes('nested.ts'))
  await transcript.getByText('嵌套:48',{exact:true}).click()
  const target = new URL((await nested).url())
  assert.deepEqual(target.searchParams.getAll('label'),['Other'])
  assert.equal(target.searchParams.get('session'),b)
  const line = page.frameLocator('iframe[src*="EditCard"]:visible').locator('.ec-fline').nth(47)
  await line.waitFor()
  assert(await line.evaluate(el=>el.getBoundingClientRect().top>0 && el.getBoundingClientRect().bottom<innerHeight))
  metrics.nested=true
  await page.locator('#cm-host [data-ptype="dir"]').click()
  await page.waitForSelector('iframe[src*="FileCard"]')
  if(process.env.RENDER_TEST_ROOT) await page.frameLocator('iframe[src*="FileCard"]:visible').getByText('src',{exact:true}).waitFor()
  assert.deepEqual(metrics.chipMatch,metrics.bubbleChips)
  metrics.blockMsg = await page.locator('#messages [data-m="78"] .mention-chip').allTextContents()
  assert.deepEqual(metrics.blockMsg,['标题档','任务','引文','表格'])
  for (const root of ['#cm-host','#messages [data-m="80"]']) {
    const loc = page.locator(root)
    for(const label of ['hello','插件','技能','abc','附件','文档']){
      console.log('click',root,label)
      if (label==='hello') {
        await loc.getByText(label,{exact:true}).first().click()
        const row=transcript.locator('.sc-stream .msg').nth(22)
        await row.waitFor()
        assert(await row.evaluate(el=>el.getBoundingClientRect().top>0 && el.getBoundingClientRect().bottom<innerHeight))
        assert.equal(await transcript.locator('.sc-compose').isVisible(),false)
        continue
      }
      if (label==='技能'||label==='插件') {
        await loc.getByText(label,{exact:true}).first().click()
        const card=page.frameLocator('iframe[src*="PluginCard"]:visible')
        await card.locator('#app[data-state=ready]').getByText(label==='技能'?'test-skill':'test-plugin',{exact:true}).first().waitFor()
        continue
      }
      const clicked = page.waitForResponse(r=>/\/gateway\/(raw\?|file-cache\/)/.test(r.url()) && r.ok())
      await loc.getByText(label,{exact:true}).first().click()
      const uri = new URL((await clicked).url())
      const n = label==='abc'?7:label==='附件'?1:8
      const files=page.frameLocator('iframe[src*="FileCard"]:visible')
      const canvas=files.locator('.wk-pdf-page[data-page="'+n+'"] canvas')
      await canvas.waitFor()
      assert(await canvas.evaluate(el=>el.width>1 && el.getBoundingClientRect().top<innerHeight && el.getBoundingClientRect().bottom>0))
      if(process.env.RENDER_EVIDENCE && label==='abc') await page.screenshot({path:process.env.RENDER_EVIDENCE})
      assert.equal(uri.origin,base.origin)
      if (label==='附件') {
        assert.equal(uri.pathname,'/gateway/file-cache/'+a+'/a%20b%23%25.pdf')
        assert.equal(uri.searchParams.get('sid'),a)
      } else {
        assert.equal(uri.pathname,'/gateway/raw')
        assert.equal(uri.searchParams.get('path'),label==='abc'?'Demo/doc #.pdf':'Demo/manual.pdf')
        assert.equal(await files.locator('.wk-pdf-num').inputValue(),String(n))
      }
    }
  }
  assert(page.url().includes(a))
  const docText=()=>editor.evaluate(el=>window.FloriaCM6.edCMG.EditorView.findFromDOM(el).state.doc.toString())
  assert.equal(await docText(),draft)
  metrics.clicks=true
  const move = id=>page.evaluate(id=>{
    history.pushState({},'', '/session/'+id)
    window.dispatchEvent(new PopStateEvent('popstate'))
  },id)
  await move(b)
  await page.waitForFunction(()=>document.querySelector('#messages')?.textContent.includes('second'))
  await page.evaluate(session=>window.replay({type:'stream-text',session,text:'old-draft'}),a)
  metrics.switched = await page.locator('.think-stream').count()===0
  await move(a)
  await page.waitForSelector('#messages [data-m="80"]')
  // Delayed first B response after B → A → B must not overwrite the most recent view.
  const pending = new Promise(resolve=>{hold=resolve})
  await move(b)
  const held = await pending
  metrics.cleared = await page.locator('#ctx-meter').evaluate(el=>el.hidden)
  await move(a)
  await page.waitForSelector('#messages [data-m="80"]')
  await move(b)
  await page.waitForFunction(()=>document.querySelector('#messages')?.textContent.includes('second'))
  const done = page.waitForResponse(r=>r.request()===held.request())
  await held.fulfill({json:{file:b+'.jsonl',messages:[user],deltaSeq:9}})
  await (await done).finished()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
  metrics.race=(await page.locator('#messages').textContent()).includes('second')
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('[目录](floria:dir/src) ')
  await page.keyboard.press('Backspace')
  metrics.remaining = await editor.evaluate(el=>window.FloriaCM6.edCMG.EditorView.findFromDOM(el).state.doc.toString())
  metrics.deleted = metrics.remaining==='' && !await editor.locator('.mention').count()
  for(const ref of [...refs,'[文件](a%23b.js#L3-7)','[对话](floria:session/'+b+')']) {
    await page.keyboard.insertText('keep '+ref+' ')
    await page.keyboard.press('Backspace')
    assert.equal(await docText(),'keep ',ref)
    await page.keyboard.press('Control+a')
  }
  await page.keyboard.insertText(blocks)
  const blockChips = sel=>page.locator(sel).allTextContents()
  metrics.blockCM = await blockChips('#cm-host .mention, #cm-host .mention-chip')
  assert.deepEqual(metrics.blockCM,metrics.blockMsg)
  assert.equal(await editor.locator('.cm-table-widget strong').textContent(),'ok')
  await editor.getByText('表格',{exact:true}).click()
  await page.frameLocator('iframe[src*="FileCard"]:visible').getByText('table',{exact:true}).waitFor()
  await editor.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(refs[3]+' '+refs[0])
  await page.keyboard.press('Enter')
  await page.waitForFunction(()=>window.sent)
  const sent=await page.evaluate(()=>window.sent.text)
  assert(sent.includes('floria:quote/pdf/doc%20%23.pdf?p0=7&p1=9)') && sent.includes('> abc') && sent.includes('> hello'))
  metrics.serialized=true
  console.log(JSON.stringify(metrics))
  if(!process.env.BASELINE){
    assert.deepEqual(errors,[])
    assert.deepEqual(metrics.writes,[0,0,0,0])
    assert.equal(metrics.streamWrites,0)
    assert.equal(metrics.stream,'draft')
    assert.equal(metrics.msgUrl,'https://example.org/test')
    assert.equal(metrics.scrollDelta,0)
    assert(metrics.before>0)
    assert.equal(metrics.file,'src/a b.ts:3-5')
    assert.equal(metrics.bubbleFile,metrics.file)
    assert.equal(metrics.dirs,4)
    assert(metrics.switched)
    assert.deepEqual(metrics.chipMatch,metrics.bubbleChips)
    assert(metrics.status && metrics.cleared && metrics.race && metrics.deleted)
    assert.deepEqual(metrics.urls,['https://example.org/test','https://example.org/a?x=1&y=2','https://example.org/x'])
    assert.deepEqual(metrics.bubbleUrls,[...metrics.urls,'https://target.org'])
    for (const k of ['url','math','chip','panel','usage','firstRetained','replaced','foldClosed','finalRetained','done']) assert(metrics[k],k)
  }
} finally { await browser.close() }
