import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import {createHost,mount,tick} from '../../shared/test-harness.mjs'
import Command from '../dist/index.js'
import {searchLocalFiles,loadMountedVolumes,getFileQuickLook} from '../dist/search-service.js'

test('A/B：有效空索引不会回退其他目录，大小写敏感路径保持原样',async()=>{
 const host=createHost();host.ipc.filesearch_query=({query})=>{assert.equal(query,'dir:/Users/Case/');return {files:[]}}
 assert.deepEqual(await searchLocalFiles('dir:/Users/Case/'),[])
 assert.deepEqual(host.ipcCalls.map(([m])=>m),['filesearch_query'])
})
test('C：所有搜索源失败有可重试错误，恢复后清除错误',async()=>{
 const host=createHost();await assert.rejects(searchLocalFiles('query'),/文件搜索不可用/)
 const view=await mount(Command,host)
 try {
  await tick(20);const row=view.item('search-error');assert.match(view.tree().props.filterBar.summaryText,/搜索失败/)
  host.ipc.filesearch_query=()=>({files:[{name:'real.txt',path:'/tmp/real.txt',size:10}]})
  await view.run(row,'重新搜索');await tick(20)
  assert.ok(view.items().some(i=>i.props.title==='real.txt'));assert.ok(!view.items().some(i=>i.props.id==='search-error'))
 }finally{view.unmount()}
})

test('搜索框为空时把空关键词原样发给宿主（宿主据此返回最近文件），不能改成 "."',async()=>{
 const host=createHost();const queries=[]
 host.ipc.filesearch_query=({query})=>{queries.push(query);return {files:query?[]:[{name:'recent.txt',path:'/tmp/recent.txt',size:1}]}}
 const view=await mount(Command,host)
 try {
  await tick(400)
  assert.equal(queries[0],'')
  assert.ok(!queries.includes('.'))
  assert.ok(view.items().some(i=>i.props.title==='recent.txt'))
 }finally{view.unmount()}
})

test('loadMountedVolumes 经 system_list_volumes 获取真实卷标与文件系统，不盲猜 C~J 盘符',async()=>{
 const host=createHost()
 host.ipc.system_list_volumes=()=>({
  volumes:[
   {path:'C:\\',label:'System',fileSystem:'NTFS',totalBytes:500e9,usedBytes:300e9,availableBytes:200e9},
   {path:'Z:\\',label:'',fileSystem:'exFAT',totalBytes:1000e9,usedBytes:100e9,availableBytes:900e9}
  ]
 })
 host.ipc.system_get_disk_usage=()=>{throw new Error('严禁盲猜盘符调用 system_get_disk_usage')}
 const volumes=await loadMountedVolumes()
 assert.equal(volumes.length,2)
 assert.deepEqual(volumes[0],{path:'C:\\',label:'System',fileSystem:'NTFS',totalBytes:500e9,availableBytes:200e9})
 assert.deepEqual(volumes[1],{path:'Z:\\',label:'磁盘',fileSystem:'exFAT',totalBytes:1000e9,availableBytes:900e9})
 assert.equal(host.ipcCalls.some(([m])=>m==='system_get_disk_usage'),false)
})

test('目录预览：宿主明确返回空目录时直接展示空目录，不再二次调用 filesystem_get_directory_contents',async()=>{
 const host=createHost()
 host.ipc.system_search_files=()=>({files:[],subdirs:[],total_matches:0,total_bytes:0})
 host.ipc.filesystem_get_directory_contents=()=>{throw new Error('空目录不得二次探测 filesystem_get_directory_contents')}
 const ql=await getFileQuickLook({name:'EmptyDir',path:'D:\\EmptyDir',isDir:true,size:0,mtime:0})
 assert.equal(ql.previewType,'directory')
 assert.deepEqual(ql.dirEntries,[])
 assert.equal(ql.totalLines,0)
 assert.equal(ql.partial,false)
 assert.equal(host.ipcCalls.some(([m])=>m==='filesystem_get_directory_contents'),false)
})

test('预览遇 PERMISSION_DENIED 时展示友好双语提示，不暴露原始英文权限报错',async()=>{
 try {
  const fileHost={
   filesystem_read_file_chunk:async()=>({success:false,errorCode:'PERMISSION_DENIED',error:'PERMISSION_DENIED: Path not authorized or symlink'})
  }
  const dirHost={
   system_search_files:async()=>({success:false,errorCode:'PERMISSION_DENIED',error:'PERMISSION_DENIED: symlink target outside grant'})
  }

  setRuntimeLocale('zh-CN')
  const fileZh=await getFileQuickLook({name:'link.txt',path:'C:\\link.txt',isDir:false,size:128,mtime:0},fileHost)
  assert.equal(fileZh.previewType,'error')
  assert.match(fileZh.error,/符号链接|授权已过期/)
  assert.doesNotMatch(fileZh.error,/PERMISSION_DENIED/)

  const dirZh=await getFileQuickLook({name:'LinkDir',path:'C:\\LinkDir',isDir:true,size:0,mtime:0},dirHost)
  assert.equal(dirZh.previewType,'error')
  assert.match(dirZh.error,/符号链接|授权已过期/)
  assert.doesNotMatch(dirZh.error,/PERMISSION_DENIED/)

  setRuntimeLocale('en-US')
  const fileEn=await getFileQuickLook({name:'link.txt',path:'C:\\link.txt',isDir:false,size:128,mtime:0},fileHost)
  assert.equal(fileEn.previewType,'error')
  assert.match(fileEn.error,/symbolic link|authorization has expired/i)
  assert.doesNotMatch(fileEn.error,/[\u4e00-\u9fa5]|PERMISSION_DENIED/)

  const dirEn=await getFileQuickLook({name:'LinkDir',path:'C:\\LinkDir',isDir:true,size:0,mtime:0},dirHost)
  assert.equal(dirEn.previewType,'error')
  assert.match(dirEn.error,/symbolic link|authorization has expired/i)
  assert.doesNotMatch(dirEn.error,/[\u4e00-\u9fa5]|PERMISSION_DENIED/)
 } finally {
  setRuntimeLocale('zh-CN')
 }
})
