// Playwright CLI run-code --filename with the local or production studio open.
async page => {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const origin = new URL(page.url()).origin;
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await page.goto(origin + '/?qa=multi-reference#studio');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#statusText').textContent === '图片服务已连接');
  const input = page.locator('#imageInput');
  assert(await input.evaluate(el => el.multiple), 'The browser file input does not support multiple selection');
  const palette = ['#a45035','#806648','#68795c','#b78e67','#67627b'];
  const swatches = await page.evaluate(colors => colors.map((color, index) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 48;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0,0,48,48);
    ctx.fillStyle = '#f7ead6';
    ctx.fillRect(6 + index * 2,8,22,32);
    return canvas.toDataURL('image/png').split(',')[1];
  }), palette);
  const fixtures = swatches.map(value => Buffer.from(value,'base64'));
  const fixture = fixtures[0];
  const sample = n => fixtures[(n - 1) % fixtures.length];
  const file = (n, padding = 0) => ({name:`reference-${n}.png`,mimeType:'image/png',buffer:padding ? Buffer.concat([sample(n),Buffer.alloc(padding)]) : sample(n)});
  const grid = page.locator('#referencePreview');
  const alert = page.locator('#referenceError');
  const expectCount = async (n) => {
    assert(await grid.locator('li').count() === n, `Expected ${n} thumbnail(s)`);
    assert(await page.locator('#referenceCount').innerText() === `${n} / 10`, 'Reference count is out of sync');
  };
  await input.setInputFiles([file(1),file(2)]);
  await expectCount(2);
  const inject = async (mode, names) => page.evaluate(({mode,names,paletted}) => {
    const files = new DataTransfer();
    for (const [index, name] of names.entries()) files.items.add(new File([Uint8Array.from(atob(paletted[index]), char => char.charCodeAt(0))],name,{type:'image/png'}));
    if (mode === 'paste') document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{bubbles:true, cancelable:true, clipboardData:files}));
    else document.querySelector('#uploadZone').dispatchEvent(new DragEvent('drop',{bubbles:true, cancelable:true, dataTransfer:files}));
  }, {mode,names,paletted:names.map(name => sample(Number(name.match(/(\d+)\.png$/)[1])).toString('base64'))});
  await inject('drop',['reference-3.png','reference-4.png']);
  await inject('paste',['reference-5.png']);
  await expectCount(5);
  await input.setInputFiles(Array.from({length:6},(_,i) => file(6+i)));
  assert(/10 张/.test(await alert.innerText()), 'A batch exceeding 10 files needs an inline error');
  await expectCount(5);
  await input.setInputFiles({name:'oversized.png',mimeType:'image/png',buffer:Buffer.alloc(20 * 1024 * 1024 + 1)});
  assert(/20 MB/.test(await alert.innerText()), 'Over-20 MB file needs an inline error');
  await expectCount(5);
  await input.setInputFiles(Array.from({length:5},(_,i) => file(6+i)));
  await expectCount(10);
  assert(await input.isDisabled(), 'Full selection should disable adding more images');
  await grid.locator('img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
  await page.screenshot({path:'outputs/multi-reference-mobile.png',animations:'disabled'});
  await page.getByRole('button',{name:'移除 reference-4.png',exact:true}).click();
  await expectCount(9);
  assert(await input.isEnabled(), 'Removing a reference must reopen a slot');
  await input.setInputFiles(file(11));
  await expectCount(10);
  const requests = [];
  await page.route('**/api/generate-stream', async route => {
    const req = route.request();
    const form = await new Response(req.postDataBuffer(), {headers:{'Content-Type':req.headers()['content-type']}}).formData();
    requests.push(form.getAll('image'));
    await route.fulfill({contentType:'application/x-ndjson',body:JSON.stringify({type:'done',result:{images:[{src:`data:image/png;base64,${fixture.toString('base64')}`}],model:'gpt-image-2.6',size:'1440x1440'}})+'\n'});
  });
  try {
    await page.locator('#prompt').fill('把参考图里的元素组合成纸本拼贴。');
    await page.locator('#submitButton').click();
    await page.locator('#resultImage').waitFor();
    const sent = requests[0] || [];
    assert(sent.map(file => file.name).join(',') === [1,2,3,5,6,7,8,9,10,11].map(n => `reference-${n}.png`).join(','), 'Original files should reach the endpoint in addition order');
    const contents = await Promise.all(sent.map(async file => Buffer.from(await file.arrayBuffer())));
    assert(contents.every((content, i) => content.equals(sample([1,2,3,5,6,7,8,9,10,11][i]))), 'A normal batch must not be compressed');
    for (let n = 10; n > 0; n--) await grid.getByRole('button').first().click();
    assert(await grid.isHidden() && await page.locator('#modeLabel').innerText() === '文生图', 'Removing all files must restore text-only mode');
    await expectCount(0);
    await input.setInputFiles([file(1,13 * 1024 * 1024),file(2,12 * 1024 * 1024)]);
    await expectCount(2);
    const confirm = page.getByRole('dialog', {name:'压缩参考图副本？'});
    await page.locator('#submitButton').click();
    await confirm.getByRole('button',{name:'取消',exact:true}).click();
    assert(!(await confirm.isVisible()) && requests.length === 1, 'Declining compression must not send a request');
    await page.locator('#submitButton').click();
    await confirm.getByRole('button',{name:'压缩并生成'}).click();
    await page.waitForFunction(() => document.querySelector('#statusText').textContent === '图片生成完成');
    assert(requests[1]?.length === 2 && requests[1].every(file => file.size > 0 && file.size < 1024 * 1024), 'Confirmed compression should send both smaller copies');
    await expectCount(2);
  } finally {
    await page.unroute('**/api/generate-stream');
  }
  return 'Verified multi-select, subsequent additions, drag-and-drop, paste, ordered 10-file upload, deletion, 20 MB limit, and opt-in compression; no paid requests';
}
