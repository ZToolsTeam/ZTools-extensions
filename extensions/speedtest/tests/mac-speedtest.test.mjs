import test,{beforeEach,afterEach} from 'node:test'
import assert from 'node:assert/strict'
import {createHost,mount,tick} from '../../shared/test-harness.mjs'
import Command,{commands} from '../dist/index.js'
import {diagnoseNetwork,measureBandwidth,networkReport} from '../dist/mac-service.js'
let host,views
const sample=()=>({host:'example.com',port:443,name:'测试节点',group:'global',protocol:'TCP',samplesMs:[1,2,3],latencyMs:2,jitterMs:1,error:null})
const diagnosis=()=>({success:true,action:'diagnose',nodes:[sample()],network:{interfaceName:'utun6',localAddresses:['192.0.2.2'],gateway:null,warning:'当前隧道未提供网关'},checkedAt:new Date().toISOString()})
const bandwidth=()=>({success:true,action:'bandwidth',downloadMbps:125,uploadMbps:40,baseRttMs:12.25,responsivenessRpm:500,downloadedBytes:128000,uploadedBytes:64000,interfaceName:'utun6',durationMs:15000,checkedAt:new Date().toISOString()})
beforeEach(()=>{host=createHost();views=[];host.ipc.system_get_platform=async()=>({success:true,platform:'macos'});host.ipc.network_speedtest=async p=>p.action==='diagnose'?diagnosis():p.action==='bandwidth'?bandwidth():{success:true,cancelled:true}})
afterEach(async()=>{for(const v of views)v.unmount();await tick()})
const calls=action=>host.ipcCalls.filter(([m,p])=>m==='network_speedtest'&&p.action===action)
async function open(c=Command){const v=await mount(c,host);views.push(v);await tick();return v}
test('真实SDK主入口：布局一，首次不自动消耗带宽；Enter真实请求后显示结果和可复制报告',async()=>{
 const v=await open();assert.equal(v.tree().props.isShowingDetail,false);assert.equal(calls('bandwidth').length,0);assert.equal(calls('diagnose').length,0)
 assert.match(v.text(),/GB 级流量/);await v.run(v.item('bandwidth'),'开始测量带宽');await tick()
 assert.equal(calls('bandwidth').length,1);assert.match(v.text(),/下载 125.0 Mbps/);assert.match(v.text(),/12.25 ms/)
 await v.tree().props.filterBar.actions[1].onAction();assert.match(host.clipboard.text,/下载 125.00 Mbps/);assert.match(host.clipboard.text,/utun6/)
 assert.ok(!host.ipcCalls.some(([m])=>m==='dllplugin_call'))
})
test('诊断快捷入口只检测节点；搜索自定义地址和单节点重测均只请求当前目标',async()=>{
 const v=await open(commands['speedtest-ping-check']);assert.equal(calls('diagnose').length,1);assert.equal(calls('bandwidth').length,0);assert.equal(v.tree().props.selectedItemId,'node-example.com:443')
 assert.match(v.text(),/TCP 3\/3/);await v.run(v.item('node-example.com:443'),'重新检测此节点');assert.equal(calls('diagnose').at(-1)[1].target,'example.com:443')
 await v.search('127.0.0.1:8080');await v.run(v.item('custom'),'检测此地址');assert.equal(calls('diagnose').at(-1)[1].target,'127.0.0.1:8080')
})
test('失败重测清除旧结果，保留真正错误，不转换成断网或伪造带宽',async()=>{
 const v=await open();await v.run(v.item('bandwidth'),'开始测量带宽');host.ipc.network_speedtest=async()=>{throw Error('Apple测试服务不可达')}
 await v.run(v.item('bandwidth'),'重新测量带宽');assert.match(v.text(),/不可达/);assert.doesNotMatch(v.text(),/125.0|下载 0/)
 host.ipc.network_speedtest=async()=>({...diagnosis(),nodes:[{...sample(),samplesMs:[],latencyMs:null,jitterMs:null,error:'ECONNREFUSED'}]})
 await v.tree().props.filterBar.actions[0].onAction();assert.match(v.text(),/ECONNREFUSED/);assert.match(v.text(),/拒绝连接/);assert.doesNotMatch(v.text(),/平均 未提供|网络已断开/)
})
test('畸形回执与不一致样本拒绝，不把缺失指标写成零',async()=>{
 for(const patch of [{downloadMbps:undefined},{downloadMbps:0},{baseRttMs:'1'},{interfaceName:[]},{durationMs:0},{checkedAt:'bad'}]){host.ipc.network_speedtest=async()=>({...bandwidth(),...patch});await assert.rejects(measureBandwidth('a'),/真实数据/)}
 for(const patch of [{protocol:['TCP']},{latencyMs:10},{jitterMs:100},{samplesMs:[]},{port:70000},{error:42}]){host.ipc.network_speedtest=async()=>({...diagnosis(),nodes:[{...sample(),...patch}]});await assert.rejects(diagnoseNetwork('a'),/回执|样本/)}
 const text=networkReport({...bandwidth(),baseRttMs:null,responsivenessRpm:null},null);assert.match(text,/未提供/);assert.doesNotMatch(text,/空闲延迟 0/)
})
test('重复操作互斥，停止等宿主确认且丢弃迟到成功，失败停止可重试',async()=>{
 const v=await open();let finish,stops=0
 host.ipc.network_speedtest=async p=>{if(p.action==='bandwidth')return new Promise(r=>{finish=r});if(++stops===1)throw Error('停止通道暂不可达');return{success:true,cancelled:true}}
 const first=v.run(v.item('bandwidth'),'开始测量带宽');await tick();await v.run(v.item('bandwidth'),'开始测量带宽');assert.equal(calls('bandwidth').length,1)
 await v.tree().props.filterBar.actions[0].onAction();assert.match(v.text(),/停止未确认/)
 await v.tree().props.filterBar.actions[0].onAction();assert.match(v.text(),/已停止/);finish(bandwidth());await first;await tick();assert.doesNotMatch(v.text(),/125.0/)
})
test('卸载会停止实际任务，迟到的失败不触发Toast或界面更新',async()=>{
 const v=await open();let fail
 host.ipc.network_speedtest=async p=>p.action==='bandwidth'?new Promise((_,reject)=>{fail=reject}):{success:true,cancelled:true}
 const run=v.run(v.item('bandwidth'),'开始测量带宽');await tick();const before=host.toasts.length;v.unmount();views=[];fail(Error('迟到错误'));await run;await tick()
 assert.equal(calls('cancel').length,1);assert.equal(host.toasts.length,before)
})
test('旧操作停止回执晚于新操作时，不覆盖新操作状态',async()=>{
 const v=await open();let finishOld,finishCancel
 host.ipc.network_speedtest=async p=>p.action==='bandwidth'?new Promise(r=>{finishOld=r}):p.action==='cancel'?new Promise(r=>{finishCancel=r}):diagnosis()
 const first=v.run(v.item('bandwidth'),'开始测量带宽');await tick();const cancelling=v.tree().props.filterBar.actions[0].onAction();await tick();finishOld(bandwidth());await first;await tick()
 await v.tree().props.filterBar.actions[0].onAction();assert.match(v.text(),/节点检测完成/);finishCancel({success:true,cancelled:true});await cancelling;assert.match(v.text(),/节点检测完成/)
})

test('预设节点单项重测保留名称和分类，中文搜索不会隐藏更新后的结果',async()=>{
 const v=await open(commands['speedtest-ping-check']);await v.dropdown('global');await v.search('测试节点')
 host.ipc.network_speedtest=async()=>({...diagnosis(),nodes:[{...sample(),name:'example.com:443',group:'custom'}]})
 await v.run(v.item('node-example.com:443'),'重新检测此节点');assert.match(v.text(),/测试节点/);assert.equal(v.item('node-example.com:443').props.title,'测试节点')
})

test('Windows：双端统一走 network_speedtest IPC 测量真实带宽与节点，绝不调用旧 dllplugin_call', async () => {
 host.ipc.system_get_platform=async()=>({success:true,platform:'windows'})
 const v=await open();assert.equal(calls('bandwidth').length,0)
 await v.run(v.item('bandwidth'),'开始测量带宽');await tick()
 assert.equal(calls('bandwidth').length,1);assert.match(v.text(),/下载 125.0 Mbps/)
 const diag=await open(commands['speedtest-ping-check']);assert.equal(calls('diagnose').length,1);assert.match(diag.text(),/TCP 3\/3/)
 assert.ok(!host.ipcCalls.some(([m])=>m==='dllplugin_call'))
 // 平台确认失败仍报真实错误，不落到任何测速界面
 host.ipc.system_get_platform=async()=>{throw Error('平台查询失败')}
 const failed=await open();assert.match(failed.text(),/平台查询失败/)
})
test('节点检测状态按失败数量描述：全部成功不提失败原因，部分失败写明数量',async()=>{
 const v=await open(commands['speedtest-ping-check'])
 const summary=()=>v.tree().props.filterBar.summaryText
 assert.equal(summary(),'节点检测完成，1 个节点均已连通');assert.doesNotMatch(summary(),/失败/)
 host.ipc.network_speedtest=async()=>({...diagnosis(),nodes:[sample(),{...sample(),host:'bad.example',samplesMs:[],latencyMs:null,jitterMs:null,error:'ETIMEDOUT'}]})
 await v.tree().props.filterBar.actions[0].onAction();await tick()
 assert.equal(summary(),'节点检测完成，1 个节点连接失败，原因见各行')
 host.ipc.network_speedtest=async()=>({...diagnosis(),nodes:[{...sample(),host:'bad.example',samplesMs:[],latencyMs:null,jitterMs:null,error:'ETIMEDOUT'}]})
 await v.run(v.item('node-bad.example:443'),'重新检测此节点');await tick()
 assert.equal(summary(),'节点检测完成，1 个节点连接失败，原因见各行')
})
test('带宽测速入口标题与主动作叫法一致',async()=>{
 const v=await open()
 assert.equal(v.item('bandwidth').props.title,'开始测量带宽')
 assert.equal(v.actions(v.item('bandwidth'))[0].props.title,'开始测量带宽')
})
test('首屏首行是无副作用的节点检测，Enter 只做延迟检测、不测带宽',async()=>{
 const v=await open();const first=v.items()[0];assert.equal(first.props.id,'diagnose')
 assert.equal(v.actions(first)[0].props.title,'检测预设节点');await v.run(first,'检测预设节点');await tick()
 assert.equal(calls('diagnose').length,1);assert.equal(calls('bandwidth').length,0);assert.equal(host.confirms.length,0)
 assert.equal(v.actions(v.item('diagnose'))[0].props.title,'重新检测预设节点')
})
test('带宽测速任何入口都先确认：取消不发请求，确认后才测量；确认内容写明时长与流量',async()=>{
 const v=await open();host.setConfirm(false)
 await v.run(v.item('bandwidth'),'开始测量带宽');await tick()
 await v.run(v.item('diagnose'),'开始测量带宽');await tick()
 assert.equal(calls('bandwidth').length,0,'取消后不得发起带宽测速');assert.equal(host.confirms.length,2)
 const c=host.confirms.at(-1);assert.match(c.message,/15 秒/);assert.match(c.message,/GB/);assert.equal(c.primaryAction.style,'destructive');assert.equal(c.dismissAction.title,'取消')
 assert.doesNotMatch(v.text(),/正在测量/)
 host.setConfirm(true);await v.run(v.item('diagnose'),'开始测量带宽');await tick()
 assert.equal(calls('bandwidth').length,1);assert.match(v.text(),/下载 125.0 Mbps/)
 host.setConfirm(false);await v.run(v.item('bandwidth'),'重新测量带宽');await tick();assert.equal(calls('bandwidth').length,1,'重测同样需确认')
})
test('带宽确认英文文案同步；测量中再次触发不弹确认',async()=>{
 host.setLocale('en-US');const v=await open();host.setConfirm(false)
 await v.run(v.item('bandwidth'),'Start Bandwidth Test');assert.match(host.confirms.at(-1).title,/^Start bandwidth test/);assert.match(host.confirms.at(-1).message,/15 seconds/);assert.equal(host.confirms.at(-1).dismissAction.title,'Cancel')
 assert.equal(v.items()[0].props.id,'diagnose');assert.equal(v.actions(v.items()[0])[0].props.title,'Check Preset Nodes')
 let finish;host.ipc.network_speedtest=async p=>p.action==='bandwidth'?new Promise(r=>{finish=r}):{success:true,cancelled:true}
 host.setConfirm(true);const job=v.run(v.item('bandwidth'),'Start Bandwidth Test');await tick();const count=host.confirms.length
 await v.run(v.item('bandwidth'),'Start Bandwidth Test');assert.equal(host.confirms.length,count);assert.equal(calls('bandwidth').length,1)
 finish(bandwidth());await job;host.setLocale('zh-CN')
})
