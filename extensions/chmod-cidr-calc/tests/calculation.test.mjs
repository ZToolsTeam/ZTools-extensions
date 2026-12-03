import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeLocale } from '@ztools/declarative-ui'
import {
  calculateIpv4Cidr,
  splitIpv4Cidr,
  isIpMembershipQuery,
  checkIpInCidr,
  convertChmod,
  isUmaskQuery,
  calculateUmask
} from '../dist/chmod-cidr-service.js'

setRuntimeLocale('zh-CN')

test('CIDR 拒绝多余斜线、前导零八位组及非整数前缀', () => {
  for (const input of ['1.2.3.4/24/junk', '1.2.3.4/24/', '01.2.3.4/24', '1.2.3.4/-1', '1.2.3.4/33', '1.2.3.4/2.5', '1.2.3.4/', '1.2.3/24']) assert.throws(() => calculateIpv4Cidr(input), input)
})

test('文档、组播、保留、广播与协议用途不能被标记为公网可路由', () => {
  for (const [ip, label] of [['192.0.2.1','文档'],['198.51.100.1','文档'],['203.0.113.42','文档'],['224.0.0.1','组播'],['240.0.0.1','保留'],['255.255.255.255','广播'],['198.18.0.1','基准'],['192.0.0.9','PCP'],['192.0.0.170','NAT64']]) {
    assert.match(calculateIpv4Cidr(ip + '/32').addressScope, new RegExp(label))
  }
  assert.match(calculateIpv4Cidr('8.8.8.8/32').addressScope, /未验证/)
})

test('/0、/31、/32 数学边界正确，点对点与单主机不冒充广播', () => {
  const zero=calculateIpv4Cidr('192.0.2.1/0')
  assert.deepEqual([zero.networkAddress,zero.broadcastAddress,zero.totalHosts,zero.usableHosts],['0.0.0.0','255.255.255.255',4294967296,4294967294])
  for (const [cidr,first,last,count] of [['10.0.0.1/31','10.0.0.0','10.0.0.1',2],['255.255.255.255/32','255.255.255.255','255.255.255.255',1]]) {
    const r=calculateIpv4Cidr(cidr)
    assert.deepEqual([r.firstUsableIp,r.lastUsableIp,r.usableHosts],[first,last,count])
    assert.equal(r.hasBroadcast,false)
  }
})

test('chmod 四位八进制与特殊权限 s/S/t/T 双向一致', () => {
  for (const [mode,symbol] of [['4755','rwsr-xr-x'],['2644','rw-r-Sr--'],['1777','rwxrwxrwt'],['7000','--S--S--T']]) {
    const result=convertChmod(mode)
    assert.equal(result.symbolic,symbol)
    assert.equal(convertChmod(symbol).octal,mode)
  }
  assert.equal(convertChmod('drwxr-xr-x').lsSymbolic,'drwxr-xr-x')
  assert.equal(convertChmod('chmod -R 0755').octal,'755')
  for (const bad of ['888','rwxrwxrws','rwt------','chmod 755 file','rwxr-xr-x; rm -rf x']) assert.throws(()=>convertChmod(bad))
})

test('错误提示不包含可被 Markdown 解释的用户原文', () => {
  for (const fn of [calculateIpv4Cidr,convertChmod]) {
    try { fn('```\n![x](https://example.invalid/image)\n```'); assert.fail('应失败') }
    catch (error) { assert.doesNotMatch(error.message,/example\.invalid|!\[/) }
  }
})

test('子网掩码写法：点分、0x 十六进制（macOS ifconfig）与空格分隔，非连续掩码拒绝', () => {
  for (const input of ['192.168.1.5 255.255.255.0', '192.168.1.5/255.255.255.0', '192.168.1.5/0xffffff00', '192.168.1.5   0xFFFFFF00']) {
    const r = calculateIpv4Cidr(input)
    assert.equal(r.prefixLength, 24, input)
    assert.equal(r.networkAddress, '192.168.1.0', input)
  }
  assert.equal(calculateIpv4Cidr('10.1.2.3/255.255.255.252').prefixLength, 30)
  assert.equal(calculateIpv4Cidr('10.1.2.3 0.0.0.0').prefixLength, 0)
  assert.equal(calculateIpv4Cidr('10.1.2.3/0xffffffff').prefixLength, 32)
  for (const bad of ['10.0.0.1/255.0.255.0', '10.0.0.1/0xff00ff00', '10.0.0.1 255.255.255.0 extra', '10.0.0.1/24 255.255.255.0', '10.0.0.1/256.0.0.0', '10.0.0.1/0xfffff']) {
    assert.throws(() => calculateIpv4Cidr(bad), bad)
  }
})

test('macOS ls -l 的 @ / + 与 Linux 的 . 标记不影响权限解析', () => {
  for (const [input, octal, ls] of [['drwxr-xr-x@', '755', 'drwxr-xr-x'], ['-rw-r--r--+', '644', '-rw-r--r--'], ['-rwsr-xr-x.', '4755', '-rwsr-xr-x']]) {
    const r = convertChmod(input)
    assert.equal(r.octal, octal, input)
    assert.equal(r.lsSymbolic, ls, input)
  }
  for (const bad of ['rwxr-xr-x@', 'drwxr-xr-x@@', 'drwxr-xr-x#']) assert.throws(() => convertChmod(bad), bad)
})

test('CIDR 子网拆分：均分 2/4/8 段精确计算，超出 /32 或非法拆分数 Fail-Fast 抛错', () => {
  const s4 = splitIpv4Cidr('10.244.0.0/16', 4)
  assert.equal(s4.childPrefixLength, 18)
  assert.equal(s4.usableHostsPerSubnet, 16382)
  assert.deepEqual(
    s4.subnets.map((s) => s.cidr),
    ['10.244.0.0/18', '10.244.64.0/18', '10.244.128.0/18', '10.244.192.0/18']
  )

  const s2 = splitIpv4Cidr('192.168.1.50/24', 2)
  assert.deepEqual(s2.subnets.map((s) => s.cidr), ['192.168.1.0/25', '192.168.1.128/25'])

  const s31 = splitIpv4Cidr('10.0.0.0/31', 2)
  assert.deepEqual(s31.subnets.map((s) => s.cidr), ['10.0.0.0/32', '10.0.0.1/32'])

  assert.throws(() => splitIpv4Cidr('10.0.0.1/32', 2), /\/32/)
  assert.throws(() => splitIpv4Cidr('10.0.0.0/31', 4), /\/32/)
  assert.throws(() => splitIpv4Cidr('10.0.0.0/24', 3), /2、4 或 8/)
})

test('IP 归属检测：准确判定属于/不属于、网络地址/广播地址与偏移量，非法格式抛错', () => {
  assert.equal(isIpMembershipQuery('192.168.1.50 in 192.168.1.0/26'), true)
  assert.equal(isIpMembershipQuery('192.168.1.0/24'), false)

  const hit = checkIpInCidr('192.168.1.50 in 192.168.1.0/26')
  assert.equal(hit.isMember, true)
  assert.equal(hit.isNetworkAddress, false)
  assert.equal(hit.isBroadcastAddress, false)
  assert.equal(hit.offsetInSubnet, 50)

  const net = checkIpInCidr('192.168.1.0 in 192.168.1.0/26')
  assert.equal(net.isMember, true)
  assert.equal(net.isNetworkAddress, true)

  const bcast = checkIpInCidr('192.168.1.63 in 192.168.1.0/26')
  assert.equal(bcast.isMember, true)
  assert.equal(bcast.isBroadcastAddress, true)

  const miss = checkIpInCidr('192.168.1.100 in 192.168.1.0/26')
  assert.equal(miss.isMember, false)
  assert.equal(miss.offsetInSubnet, undefined)

  for (const bad of ['192.168.1.1', '999.1.1.1 in 192.168.1.0/24', '192.168.1.1 in 192.168.1.0/33']) {
    assert.throws(() => checkIpInCidr(bad), bad)
  }
})

test('umask 换算与 chmod 反向 umask 推演准确，非法 umask 抛错', () => {
  assert.equal(isUmaskQuery('umask 022'), true)
  assert.equal(isUmaskQuery('755'), false)

  const u022 = calculateUmask('umask 022')
  assert.equal(u022.umask, '0022')
  assert.equal(u022.dirOctal, '755')
  assert.equal(u022.dirSymbolic, 'rwxr-xr-x')
  assert.equal(u022.fileOctal, '644')
  assert.equal(u022.fileSymbolic, 'rw-r--r--')

  const u027 = calculateUmask('umask 0027')
  assert.equal(u027.dirOctal, '750')
  assert.equal(u027.fileOctal, '640')

  const u077 = calculateUmask('umask 077')
  assert.equal(u077.dirOctal, '700')
  assert.equal(u077.fileOctal, '600')

  assert.equal(convertChmod('755').impliedDirUmask, '022')
  assert.equal(convertChmod('755').impliedFileUmask, undefined)
  assert.equal(convertChmod('644').impliedFileUmask, '022')

  for (const bad of ['umask', 'umask ', 'umask 888', 'umask 1022', 'umask abc']) {
    assert.throws(() => calculateUmask(bad), bad)
  }
})
