import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import { getDeclarativeBridge } from '@ztools/declarative-ui'
import { createHost, mount, mountPushed, tick } from '../../shared/test-harness.mjs'
import {
  commands,
  detectClipboardSqlHint,
  extractAndMergeMyBatisLogs,
  formatAndMinifySql,
  mergeMyBatisLog,
  parseDdlToEntities,
} from '../dist/index.js'

const host = createHost()
const views = []
test.beforeEach(() => host.reset())
test.afterEach(() => views.splice(0).forEach(v => v.unmount()))

async function open(tab = 'sql-formatter') {
  const view = await mount(commands[tab])
  views.push(view)
  return view
}

async function edit(view, source, dialect = 'sqlite') {
  if (view.items().some(item => item.props.id === 'input')) {
    await view.run(view.item('input'), '编辑 SQL')
  } else {
    view.tree().props.filterBar.actions.find(a => a.id === 'edit').onAction()
    await tick()
  }
  const form = await mountPushed(host)
  views.push(form)
  await form.fill('dialect', dialect)
  await form.fill('source', source)
  return form
}

async function submit(form) {
  await form.run(null, '生成结果')
  await tick()
}

const sqliteCases = [
  'select 1 -- 保留注释结束\n + 2 as total;',
  "select ' a  b\n c' as \"order by\", 'O''Reilly' as value;",
  'select 4 /* ? */ + 3, 1 != 2, 8 >= 4, 8 << 1;',
  "select '__ZSQL_LIT_0__', '__ZSQL_LIT_1__', '```sql', '/*x*/';",
  'with sample as (select 1 as n union all select 2) select sum(n) from sample where n > 0;',
  "select json_extract('{\"x\": 2}', '$.x') as n;",
]

test('SQLite 实际执行：格式化及精简保持注释、字面量和操作符语义', () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const source of sqliteCases) {
      const expected = db.prepare(source).all()
      for (const keywordCase of ['preserve', 'upper', 'lower']) {
        const result = formatAndMinifySql(source, 'sqlite', { keywordCase })
        assert.deepEqual(db.prepare(result.beautified).all(), expected)
        assert.deepEqual(db.prepare(result.minified).all(), expected)
      }
    }
    db.exec('CREATE TABLE unicode_names(foo INTEGER, "foo\u00a0bar" INTEGER); INSERT INTO unicode_names VALUES (1, 2)')
    const unicodeSql = 'SELECT foo\u00a0bar FROM unicode_names'
    for (const output of [
      formatAndMinifySql(unicodeSql, 'sqlite').beautified,
      formatAndMinifySql(unicodeSql, 'sqlite').minified,
    ]) {
      assert.deepEqual(db.prepare(output).all(), db.prepare(unicodeSql).all())
    }
    db.exec('CREATE TABLE t (__ZSQL_LIT_0__ INTEGER, "order by" TEXT); INSERT INTO t VALUES (4, \'原字段\')')
    const source = 'select __ZSQL_LIT_0__, `order by` from t'
    for (const result of Object.values(formatAndMinifySql(source, 'sqlite')).filter(v => typeof v === 'string')) {
      assert.deepEqual(db.prepare(result).all(), db.prepare(source).all())
    }
  } finally {
    db.close()
  }
})

test('SQL 多级缩进美化：SELECT 列换行、WHERE AND/OR 缩进、BETWEEN 保护、CASE WHEN 与子查询', () => {
  const sql =
    "select o.id, o.order_sn, case when o.total > 100 then 'high' else 'low' end as tier from orders o where o.status = 'PAID' and o.created_at between '2026-01-01' and '2026-12-31' and o.user_id in (select u.id from users u where u.active = 1 and u.role = 'vip') group by o.id having count(*) > 0 and sum(o.total) > 10 order by o.id desc limit 20;"
  const { beautified } = formatAndMinifySql(sql, 'sqlite', { keywordCase: 'upper', indentWidth: 2 })
  assert.match(beautified, /^SELECT\n  o\.id,\n  o\.order_sn,/)
  assert.match(beautified, /\nWHERE o\.status = 'PAID'\n  AND o\.created_at BETWEEN '2026-01-01' AND '2026-12-31'\n  AND o\.user_id IN \(\n  SELECT u\.id\n  FROM users u\n  WHERE u\.active = 1\n    AND u\.role = 'vip'\n\)/)
  assert.match(beautified, /\nGROUP BY o\.id\nHAVING count\(\*\) > 0\n  AND sum\(o\.total\) > 10\nORDER BY o\.id DESC\nLIMIT 20;/)
  // 确保字符串内字面量大小写未被修改
  assert.match(beautified, /'PAID'/)
  assert.match(beautified, /'high'/)
  assert.match(beautified, /'vip'/)

  const db = new DatabaseSync(':memory:')
  try {
    db.exec(
      "CREATE TABLE users(id INTEGER, active INTEGER, role TEXT); CREATE TABLE orders(id INTEGER, order_sn TEXT, total INTEGER, status TEXT, created_at TEXT, user_id INTEGER);"
    )
    db.exec(
      "INSERT INTO users VALUES (1, 1, 'vip'); INSERT INTO orders VALUES (10, 'SN1', 200, 'PAID', '2026-06-01', 1);"
    )
    assert.deepEqual(db.prepare(beautified).all(), db.prepare(sql).all())
  } finally {
    db.close()
  }
})

test('SQL 方言：必要换行、MySQL注释、PG dollar字符串及嵌套注释保持原文', () => {
  const pg =
    "select $tag$ from ' ? \n 中文 $tag$, E'O\\'Reilly', 'one'\n 'two' /* outer /* nested */ still */ from sample"
  const formatted = formatAndMinifySql(pg, 'postgresql')
  for (const output of [formatted.beautified, formatted.minified]) {
    assert.match(output, /\$tag\$ from ' \? \n 中文 \$tag\$/)
    assert.match(output, /'one'\n 'two'|'one'\n\s*'two'/)
    assert.match(output, /\/\* outer \/\* nested \*\/ still \*\//)
  }
  assert.match(formatAndMinifySql("select 'a' /*注释*/\n'b'", 'postgresql').minified, /\/\*注释\*\/\n'b'/)
  const mysql = "select `order by`, 'a\\'b' # 注释\n from t where x=1--2"
  assert.match(formatAndMinifySql(mysql).minified, /# 注释\nfrom t/)
  assert.match(formatAndMinifySql(mysql).minified, /1--2$/)
  assert.equal(
    formatAndMinifySql('select 1 --' + String.fromCharCode(127) + 'note\n+2').minified,
    'select 1 --' + String.fromCharCode(127) + 'note\n+2'
  )
  for (const invalid of ['', '/* 注释 */', "select 'broken", 'select (1', 'select 1)', 'select /* bad', 'select $$bad']) {
    assert.throws(() => formatAndMinifySql(invalid, 'postgresql'))
  }
  assert.throws(() => formatAndMinifySql('x'.repeat(256 * 1024 + 1)))
  assert.throws(() => formatAndMinifySql('select ('.repeat(65)))
})

test('MyBatis 实际 SQLite：引号、反斜杠、逗号、NULL、布尔和精确数字还原', () => {
  const source =
    "==>  Preparing: SELECT ? as author, ? as path, ? as location, ? as absent, ? as enabled, ? as n, '?' as literal /* ? */\n==> Parameters: O'Reilly(String), C:\\temp\\file(String), Seattle, WA(String), null, true(Boolean), 1.2e3(Double)"
  const result = mergeMyBatisLog(source, 'sqlite')
  assert.equal(result.isSuccess, true, result.errorMessage)
  assert.equal(result.placeholderCount, 6)
  const db = new DatabaseSync(':memory:')
  try {
    assert.deepEqual({ ...db.prepare(result.mergedSql).get() }, {
      author: "O'Reilly",
      path: 'C:\\temp\\file',
      location: 'Seattle, WA',
      absent: null,
      enabled: 1,
      n: 1200,
      literal: '?',
    })
  } finally {
    db.close()
  }
  const mysql = mergeMyBatisLog("Preparing: SELECT ?\nParameters: a\\b'c(String)")
  assert.equal(mysql.mergedSql, "SELECT 'a\\\\b''c'")
  assert.equal(mergeMyBatisLog('Preparing: SELECT 1\nParameters: ', 'sqlite').isSuccess, true)
  assert.equal(mergeMyBatisLog('Preparing: SELECT ?\nFROM t\nParameters: 1(Integer)', 'sqlite').isSuccess, false)
  assert.equal(
    mergeMyBatisLog('Preparing: SELECT ?\nParameters: 9223372036854775807(Long)', 'sqlite').mergedSql,
    'SELECT 9223372036854775807'
  )
})

test('MyBatis 混杂多行控制台日志批量提取：自动忽略时间戳/INFO/Total 并逐组还原与行号隔离', () => {
  const mixedLog = [
    '2026-12-01 14:20:01.102 INFO  [http-nio-8080-exec-1] c.e.OrderService : start query',
    '2026-12-01 14:20:01.115 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.selectList : ==>  Preparing: SELECT o.id, o.order_sn FROM orders o WHERE o.status = ? AND o.user_id = ?',
    '2026-12-01 14:20:01.116 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.selectList : ==> Parameters: PAID(String), 10086(Long)',
    '2026-12-01 14:20:01.120 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.selectList : <==      Total: 2',
    '',
    '2026-12-01 14:20:02.001 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.updateStatus : ==>  Preparing: UPDATE orders SET status = ? WHERE id = ?',
    '2026-12-01 14:20:02.002 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.updateStatus : ==> Parameters: DONE(String), 10(Long)',
    '2026-12-01 14:20:02.005 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.updateStatus : <==    Updates: 1',
    '2026-12-01 14:20:02.100 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.badQuery : ==>  Preparing: SELECT * FROM orders WHERE id = ? AND code = ?',
    '2026-12-01 14:20:02.101 DEBUG [http-nio-8080-exec-1] c.e.m.OrderMapper.badQuery : ==> Parameters: 99(Long)',
  ].join('\n')

  const batch = extractAndMergeMyBatisLogs(mixedLog, 'sqlite', { keywordCase: 'upper' })
  assert.equal(batch.isSuccess, true)
  assert.equal(batch.entries.length, 3)
  assert.equal(batch.successCount, 2)
  assert.equal(batch.failureCount, 1)
  assert.equal(batch.entries[0].summary, '#1 SELECT orders')
  assert.equal(batch.entries[0].preparingLine, 2)
  assert.equal(batch.entries[0].parametersLine, 3)
  assert.match(batch.entries[0].beautifiedMergedSql, /WHERE o\.status = 'PAID'\n  AND o\.user_id = 10086/)
  assert.equal(batch.entries[1].summary, '#2 UPDATE orders')
  assert.equal(batch.entries[1].mergedSql, "UPDATE orders SET status = 'DONE' WHERE id = 10")
  assert.equal(batch.entries[2].isSuccess, false)
  assert.equal(batch.entries[2].hasCountMismatch, true)
  assert.equal(batch.entries[2].parametersLine, 10)
  assert.match(batch.combinedBeautifiedSql, /SELECT[\s\S]*UPDATE orders/)

  const hint = detectClipboardSqlHint(mixedLog)
  assert.deepEqual(hint?.tab, 'mybatis')
  assert.equal(hint?.count, 3)
  assert.equal(detectClipboardSqlHint('hello world plain text'), null)
})

test('MyBatis 缺日志、数量不符、歧义和错误类型不产生可复制SQL', () => {
  for (const input of [
    'Preparing: SELECT ?, ?\nParameters: 1(Integer)',
    'Preparing: SELECT ?\nParameters: yes(Boolean)',
    'Preparing: SELECT ?\nParameters: invalid(Double)',
    'Preparing: SELECT ?\nParameters: 1.2(Long)',
    'Preparing: SELECT ?\nParameters: data(byte[])',
    'Preparing: SELECT ?\nParameters: a(String), b(String)',
    'Preparing: SELECT 1',
    'Preparing: SELECT ? Parameters: 1(Integer)',
    'Preparing: SELECT 1\nParameters: \nPreparing: SELECT 2\nParameters: ',
    'Parameters: 1(Integer)\nPreparing: SELECT ?',
  ]) {
    const result = mergeMyBatisLog(input, 'sqlite')
    assert.equal(result.isSuccess, false, input)
    assert.equal(result.mergedSql, '')
    assert.equal(result.beautifiedMergedSql, '')
  }
  assert.equal(mergeMyBatisLog("Preparing: SELECT doc ? 'key'\nParameters: 1(Integer)", 'postgresql').isSuccess, false)
  assert.equal(mergeMyBatisLog('Preparing: SELECT ?\nParameters:  a (String)', 'sqlite').params[0].value, ' a ')
})

const ddl = `CREATE TABLE "demo_records" (
  id BIGINT NOT NULL,
  name VARCHAR(64),
  amount DECIMAL(18,2) NOT NULL DEFAULT 0.00,
  enabled BOOLEAN,
  birthday DATE,
  created_at TIMESTAMP,
  payload JSON,
  photo BLOB,
  "class" TEXT DEFAULT 'ignore,),not null',
  PRIMARY KEY(id), CHECK (length(name) > 0)
);`

test('真实 SQLite 建表结构对照：单行/多行、嵌套默认值、表级主键与可空列', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(ddl)
    const actual = db.prepare('PRAGMA table_info(demo_records)').all()
    for (const input of [ddl, ddl.replace(/\n/g, ' ')]) {
      const result = parseDdlToEntities(input, 'sqlite')
      assert.equal(result.isValid, true, result.warningMessage)
      assert.deepEqual(
        result.columns.map(c => c.name),
        actual.map(c => c.name)
      )
      assert.deepEqual(
        result.columns.map(c => c.nullable),
        actual.map(c => !c.notnull && !c.pk)
      )
      assert.match(result.generatedCode.typescript, /"amount": string;/)
      assert.match(result.generatedCode.typescript, /"enabled": boolean \| null;/)
      assert.match(result.generatedCode.golang, /Enabled \*bool/)
      assert.match(result.generatedCode.java, /import java.time.LocalDate;/)
      assert.doesNotMatch(result.generatedCode.java, /lombok/)
    }
  } finally {
    db.close()
  }
})

test('DDL 多表批量转换与工程选项：驼峰命名、Lombok @Data、MyBatis-Plus 与 GORM 开关', () => {
  const multiDdl = `
    CREATE TABLE t_orders (
      id BIGINT NOT NULL PRIMARY KEY,
      order_sn VARCHAR(64) NOT NULL,
      created_at TIMESTAMP
    );
    CREATE TABLE t_order_items (
      item_id BIGINT NOT NULL PRIMARY KEY,
      order_id BIGINT NOT NULL,
      unit_price DECIMAL(10,2) NOT NULL
    );
  `
  const result = parseDdlToEntities(multiDdl, 'mysql', {
    namingStyle: 'camel',
    javaLombok: true,
    javaMybatisPlus: true,
    goGormTag: false,
  })
  assert.equal(result.isValid, true, result.warningMessage)
  assert.equal(result.tables.length, 2)
  assert.deepEqual(result.tableNames, ['t_orders', 't_order_items'])
  assert.match(result.generatedCode.typescript, /export interface OrdersModel/)
  assert.match(result.generatedCode.typescript, /export interface OrderItemsModel/)
  assert.match(result.generatedCode.typescript, /\n  orderSn: string;/)
  assert.match(result.generatedCode.java, /import lombok\.Data;/)
  assert.match(result.generatedCode.java, /@Data\n@TableName\("t_orders"\)/)
  assert.match(result.generatedCode.java, /@TableId\("id"\)\n  private Long id;/)
  assert.match(result.generatedCode.java, /@TableField\("order_sn"\)\n  private String orderSn;/)
  assert.doesNotMatch(result.generatedCode.golang, /gorm:/)
  assert.match(result.generatedCode.golang, /json:\\"orderSn\\"/)

  const hint = detectClipboardSqlHint(multiDdl)
  assert.deepEqual(hint?.tab, 'ddl')
  assert.equal(hint?.count, 2)
})

test('生成代码通过真实 TypeScript、Go、Java编译；特殊字段及注释不破坏代码', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'ztools-sql-model-'))
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  const compiler = [
    'node_modules/typescript/bin/tsc',
    'electron-client/node_modules/typescript/bin/tsc',
    'frontend/node_modules/typescript/bin/tsc',
    'packages/declarative-ui/node_modules/typescript/bin/tsc',
    '../node_modules/typescript/bin/tsc',
  ]
    .map(p => path.resolve(repo, p))
    .find(existsSync)
  assert.ok(compiler, '需要项目 TypeScript 编译器')
  const result = parseDdlToEntities(
    "CREATE TABLE demo_models (`first-name` text, first_name text, `class` text, amount decimal(20,4) NOT NULL, birthday date, data json, bytes blob, `中文` text COMMENT '*/ \\\\u000a 注释', id bigint unsigned)"
  )
  assert.equal(result.isValid, true, result.warningMessage)
  try {
    writeFileSync(path.join(root, 'model.ts'), result.generatedCode.typescript)
    execFileSync(
      process.execPath,
      [compiler, '--noEmit', '--strict', '--skipLibCheck', '--target', 'ES2022', path.join(root, 'model.ts')],
      { cwd: root, encoding: 'utf8' }
    )
    writeFileSync(path.join(root, 'model.go'), result.generatedCode.golang)
    if (spawnSync('go', ['version']).status === 0) {
      execFileSync('go', ['test', path.join(root, 'model.go')], {
        encoding: 'utf8',
        env: { ...process.env, GOWORK: 'off' },
      })
    } else {
      t.diagnostic('当前环境无 Go；Go 编译需在具备工具链的机器复核')
    }
    const name = result.generatedCode.java.match(/public class (\w+)/)[1]
    writeFileSync(path.join(root, name + '.java'), result.generatedCode.java)
    if (spawnSync('javac', ['-version']).status === 0) {
      execFileSync('javac', ['-encoding', 'UTF-8', path.join(root, name + '.java')], { encoding: 'utf8' })
    } else {
      t.diagnostic('当前环境无 javac；Java 编译需在具备工具链的机器复核')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('DDL错误不输出半成品；未知类型提示，引用注释中的逗号括号不拆列', () => {
  for (const input of [
    '',
    'SELECT example(\n id int\n)',
    'CREATE TABLE demo (id int',
    'CREATE TABLE demo (id int,)',
    'CREATE TABLE demo (id int); DROP TABLE demo;',
    'CREATE TABLE demo (id int, id int)',
    'CREATE TABLE demo (id int, PRIMARY KEY (missing))',
  ]) {
    const result = parseDdlToEntities(input)
    assert.equal(result.isValid, false, input)
    assert.deepEqual(result.generatedCode, { typescript: '', golang: '', java: '' })
  }
  const result = parseDdlToEntities(
    "CREATE TABLE schema1.demo (id uuid NOT NULL, value custom_type, note text COMMENT 'a,b) and NOT NULL', label enum('a,b', 'c') DEFAULT 'a,b')"
  )
  assert.equal(result.isValid, true, result.warningMessage)
  assert.equal(result.tableName, 'demo')
  assert.equal(result.columns.length, 4)
  assert.equal(result.columns[2].nullable, true)
  assert.equal(result.columns[2].comment, 'a,b) and NOT NULL')
  assert.match(result.warnings.join('\n'), /custom_type|CUSTOM_TYPE/)
})

test('三个显式快捷入口没有示例冒充结果；表单保留多行、取消与错误不替换旧内容', async () => {
  for (const [code, tab] of [
    ['sql-formatter', 'formatter'],
    ['mybatis-merge', 'mybatis'],
    ['ddl-to-entity', 'ddl'],
  ]) {
    const v = await open(code)
    assert.equal(v.tree().props.searchBarAccessory.props.value, tab)
    assert.equal(v.items().length, 1)
    assert.equal(v.items()[0].props.id, 'input')
    assert.doesNotMatch(v.text(), /已美化对齐|t_user_account|张三|复制美化 SQL/)
  }
  const v = await open()
  const form = await edit(v, sqliteCases[0])
  await submit(form)
  assert.equal(host.pushed.length, 0)
  await v.run(v.item('minified'), '复制压缩为单行 SQL')
  assert.match(host.clipboard.text, /-- 保留注释结束\n/)
  await v.search('单行')
  assert.equal(v.items().length, 1)
  const bad = await edit(v, "select 'broken")
  await submit(bad)
  assert.equal(host.pushed.length, 1)
  assert.equal(host.lastToast().style, 'FAILURE')
  await v.search('')
  assert.equal(v.items().length, 2)
  assert.match(v.text(), /保留注释结束/)
  host.pushed.pop()
})

test('MyBatis与DDL实际声明式链路：混杂多组日志、复制回贴、另存为文件与错误清理', async () => {
  const v = await open('mybatis-merge')
  host.clipboard.text = [
    '2026-12-01 INFO start',
    '==>  Preparing: SELECT id FROM orders WHERE status = ?',
    '==> Parameters: PAID(String)',
    '<== Total: 1',
    '==>  Preparing: UPDATE orders SET status = ? WHERE id = ?',
    '==> Parameters: DONE(String), 7(Long)',
  ].join('\n')
  await v.run(v.item('input'), '读取剪贴板')
  assert.ok(v.item('merged-all'))
  assert.ok(v.item('mybatis-1'))
  assert.ok(v.item('mybatis-2'))
  await v.run(v.item('mybatis-1'), '复制#1 SELECT orders')
  assert.match(host.clipboard.text, /WHERE status = 'PAID'/)
  await v.run(v.item('mybatis-2'), '复制并回贴原编辑器')
  assert.equal(host.clipboard.pasted.length, 1)
  assert.match(host.clipboard.pasted[0], /UPDATE orders\nSET status = 'DONE'\nWHERE id = 7/)

  // 测试另存为 .sql（经由 DeclarativeBridge.hostTransport）
  const bridge = getDeclarativeBridge()
  const prevTransport = bridge.hostTransport
  const calls = []
  try {
    bridge.hostTransport = {
      async call(method, params) {
        calls.push([method, params])
        if (method === 'window_show_save_dialog') return { canceled: false, filePath: '/tmp/restored.sql' }
        if (method === 'filesystem_write_file') return { ok: true }
        throw new Error(`unexpected ${method}`)
      },
    }
    await v.run(v.item('merged-all'), '另存为 .sql 文件')
    assert.equal(calls.length, 2)
    assert.equal(calls[0][0], 'window_show_save_dialog')
    assert.equal(calls[1][0], 'filesystem_write_file')
    assert.equal(calls[1][1].path, '/tmp/restored.sql')
    assert.equal(host.lastToast().style, 'SUCCESS')
  } finally {
    bridge.hostTransport = prevTransport
  }

  host.clipboard.text = 'Preparing: SELECT ?\nParameters: '
  await v.tree().props.filterBar.actions.find(a => a.id === 'clipboard').onAction()
  await tick()
  assert.equal(v.items()[0].props.id, 'input')
  assert.equal(host.lastToast().style, 'FAILURE')

  await v.dropdown('ddl')
  const form = await edit(v, ddl)
  await submit(form)
  for (const [id, title] of [
    ['typescript', 'TypeScript 模型'],
    ['golang', 'Go 模型'],
    ['java', 'Java 模型'],
  ]) {
    await v.run(v.item(id), '复制' + title)
    assert.equal(host.clipboard.text, parseDdlToEntities(ddl, 'sqlite').generatedCode[id])
  }
  // 快捷切换驼峰命名与 Lombok
  await v.run(v.item('typescript'), '切换命名风格（当前：原名）')
  await v.run(v.item('typescript'), '复制TypeScript 模型')
  assert.match(host.clipboard.text, /\n  createdAt: string \| null;/)
  await v.dropdown('mybatis')
  assert.equal(v.items()[0].props.id, 'input', '模式各自保留输入而不混用')
})

test('剪贴板智能探测仅提示不伪造结果，用户点击一键解析载入后才切换并解析', async () => {
  host.clipboard.text = '==> Preparing: SELECT * FROM orders WHERE id = ?\n==> Parameters: 42(Long)'
  const v = await open('sql-formatter')
  assert.equal(v.items().length, 1)
  assert.equal(v.items()[0].props.id, 'input')
  assert.match(v.tree().props.filterBar.summaryText, /检测到剪贴板含 MyBatis 日志/)
  await v.tree().props.filterBar.actions.find(a => a.id === 'clipboard').onAction()
  await tick()
  assert.equal(v.tree().props.searchBarAccessory.props.value, 'mybatis')
  assert.ok(v.item('merged'))
  assert.match(v.text(), /WHERE id = 42/)
})

test('慢剪贴板读取不会覆盖编辑或串到其他模式；卸载及失败均无假成功', async () => {
  const bridge = getDeclarativeBridge()
  const read = bridge.readClipboardText
  const resolvers = []
  try {
    bridge.readClipboardText = () =>
      new Promise(done => {
        resolvers.push(done)
      })
    const v = await open()
    // 第 1 次是挂载静默探测；第 2 次是用户点击读取剪贴板
    const duringEdit = v.run(v.item('input'), '读取剪贴板')
    await tick()
    const form = await edit(v, 'select 42')
    await submit(form)
    while (resolvers.length) resolvers.shift()('select 99')
    await duringEdit
    await tick()
    assert.match(v.text(), /select 42/)
    assert.doesNotMatch(v.text(), /select 99/)

    const duringSwitch = v.tree().props.filterBar.actions[0].onAction()
    await tick()
    await v.dropdown('mybatis')
    while (resolvers.length) resolvers.shift()('select 100')
    await duringSwitch
    await tick()
    assert.equal(v.items()[0].props.id, 'input')

    await v.dropdown('formatter')
    assert.match(v.text(), /select 42/)
    const duringUnmount = v.tree().props.filterBar.actions[0].onAction()
    await tick()
    v.unmount()
    while (resolvers.length) resolvers.shift()('select 101')
    await duringUnmount
    await tick()
    assert.equal(host.toasts.length, 0)

    bridge.readClipboardText = async () => {
      throw new Error('测试读取失败')
    }
    const bad = await open()
    await bad.run(bad.item('input'), '读取剪贴板')
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(host.lastToast().message, /测试读取失败/)
  } finally {
    bridge.readClipboardText = read
  }
})

test('SQLite 非整数主键仍允许 NULL；MySQL tinyint(1) 保留整数范围', () => {
  const cases = [
    'CREATE TABLE demo (id TEXT PRIMARY KEY)',
    'CREATE TABLE demo (id INTEGER PRIMARY KEY DESC)',
    'CREATE TABLE demo (id TEXT, PRIMARY KEY(id))',
    'CREATE TABLE demo (id INTEGER PRIMARY KEY)',
    'CREATE TABLE demo (id TEXT PRIMARY KEY) WITHOUT ROWID',
    'CREATE TABLE demo (id TEXT PRIMARY KEY) STRICT',
  ]
  for (const source of cases) {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(source)
      let permitsNull = false
      try {
        db.exec('INSERT INTO demo(id) VALUES (NULL)')
        permitsNull = db.prepare('SELECT id FROM demo').get().id === null
      } catch (error) {
        assert.match(error.message, /NOT NULL/)
      }
      assert.equal(parseDdlToEntities(source, 'sqlite').columns[0].nullable, permitsNull, source)
    } finally {
      db.close()
    }
  }
  const tiny = parseDdlToEntities('CREATE TABLE demo (flag tinyint(1) NOT NULL)')
  assert.match(tiny.generatedCode.typescript, /"flag": number;/)
})

test('特殊名称不能被JSON/GORM标签误解释；实际Go序列化保留字段键名', t => {
  for (const name of ['', 'a,b', 'a;primaryKey', '-', 'quote"name', 'back\\slash']) {
    const result = parseDdlToEntities(`CREATE TABLE demo (\`${name}\` text)`)
    assert.equal(result.isValid, false, name)
    assert.match(result.warningMessage, /JSON\/GORM/)
  }
  if (spawnSync('go', ['version']).status !== 0) {
    t.diagnostic('需要 Go 工具链执行序列化验证')
    return
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'ztools-sql-json-'))
  try {
    const result = parseDdlToEntities(
      'CREATE TABLE demo (`first-name` text NOT NULL, `中文` text NOT NULL, `a:b` text NOT NULL)'
    )
    assert.equal(result.isValid, true, result.warningMessage)
    writeFileSync(
      path.join(dir, 'main.go'),
      result.generatedCode.golang.replace('package models', 'package main\nimport "encoding/json"\nimport "fmt"') +
        '\nfunc main() { data, err := json.Marshal(DemoModel{FirstName: "first", Field: "second", AB: "third"}); if err != nil { panic(err) }; fmt.Println(string(data)) }'
    )
    const json = execFileSync('go', ['run', path.join(dir, 'main.go')], {
      encoding: 'utf8',
      env: { ...process.env, GOWORK: 'off' },
    })
    assert.deepEqual(JSON.parse(json), { 'first-name': 'first', 中文: 'second', 'a:b': 'third' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PostgreSQL仅裸标识符转小写；MySQL SERIAL/ZEROFILL遵循真实整数范围', () => {
  const pg = parseDdlToEntities('CREATE TABLE Users (UserID BIGINT, "DisplayName" TEXT, PRIMARY KEY(UserID))', 'postgresql')
  assert.equal(pg.isValid, true, pg.warningMessage)
  assert.equal(pg.tableName, 'users')
  assert.deepEqual(
    pg.columns.map(c => c.name),
    ['userid', 'DisplayName']
  )
  assert.equal(pg.columns[0].nullable, false)
  assert.match(pg.generatedCode.golang, /column:userid/)
  const mysql = parseDdlToEntities('CREATE TABLE items (id SERIAL, count BIGINT ZEROFILL)')
  assert.equal(mysql.isValid, true, mysql.warningMessage)
  assert.equal(mysql.columns[0].nullable, false)
  assert.ok(mysql.columns.every(c => c.unsigned))
  assert.match(mysql.generatedCode.typescript, /"id": string;/)
  assert.match(mysql.generatedCode.java, /public BigInteger id;/)
  assert.match(mysql.generatedCode.golang, /Id uint64/)
  assert.match(mysql.generatedCode.golang, /Count \*uint64/)
})

test('美化：连接修饰词与 JOIN 同行，同名函数 LEFT()/RIGHT() 与 CHARACTER SET 不换行，执行结果不变', () => {
  const source =
    'select a.id, left(a.name, 2) as l, right(a.name, 1) as r from a left join b on a.id = b.id inner join c on c.id = a.id left outer join d on d.id = a.id cross join e natural join f where a.id > 0 order by a.id'
  const { beautified } = formatAndMinifySql(source, 'sqlite')
  assert.deepEqual(beautified.split('\n'), [
    'select',
    '  a.id,',
    '  left(a.name, 2) as l,',
    '  right(a.name, 1) as r',
    'from a',
    'left join b on a.id = b.id',
    'inner join c on c.id = a.id',
    'left outer join d on d.id = a.id',
    'cross join e',
    'natural join f',
    'where a.id > 0',
    'order by a.id',
  ])
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(
      'CREATE TABLE a(id INTEGER, name TEXT); CREATE TABLE b(id INTEGER); CREATE TABLE c(id INTEGER); CREATE TABLE d(id INTEGER); CREATE TABLE e(x INTEGER); CREATE TABLE f(id INTEGER, name TEXT);'
    )
    db.exec(
      "INSERT INTO a VALUES (1, '甲乙丙'); INSERT INTO b VALUES (1); INSERT INTO c VALUES (1); INSERT INTO d VALUES (1); INSERT INTO e VALUES (9); INSERT INTO f VALUES (1, '甲乙丙');"
    )
    const runnable = source.replace('left(a.name, 2)', 'substr(a.name, 1, 2)').replace('right(a.name, 1)', 'substr(a.name, -1)')
    assert.deepEqual(db.prepare(formatAndMinifySql(runnable, 'sqlite').beautified).all(), db.prepare(runnable).all())
  } finally {
    db.close()
  }
  assert.doesNotMatch(formatAndMinifySql('create table t (a varchar(3) character set utf8mb4)').beautified, /\nset/i)
  assert.match(formatAndMinifySql('update t set a = 1').beautified, /^update t\nset a = 1$/)
  assert.equal(formatAndMinifySql('select left(x,1)from t').beautified, 'select left(x,1)from t')
})

test('空状态按模式给出不同的引导，标题不缺空格，提示里不写 ⌘/Ctrl 混写快捷键，中英双语切换完整', async () => {
  const seen = new Set()
  for (const tab of ['sql-formatter', 'mybatis-merge', 'ddl-to-entity']) {
    const view = await open(tab)
    const item = view.item('input')
    assert.doesNotMatch(item.props.title, /开始SQL/)
    assert.doesNotMatch(`${item.props.subtitle} ${item.props.detail.props.markdown}`, /⌘\/Ctrl|Ctrl\+Enter|⌘/)
    seen.add(item.props.detail.props.markdown)
  }
  assert.equal(seen.size, 3)
  const view = await open('mybatis-merge')
  assert.match(view.item('input').props.detail.props.markdown, /Preparing/)
  await view.run(view.item('input'), '编辑 SQL')
  const form = await mountPushed(host)
  try {
    assert.doesNotMatch(form.text(), /⌘\/Ctrl/)
  } finally {
    form.unmount()
  }
  host.setLocale('en-US')
  const enView = await open('sql-formatter')
  assert.match(enView.item('input').props.title, /Load SQL/)
})

test('UNION ALL 后的 SELECT 自动换行，无 ==> 前缀的日志框架 MyBatis 输出同样准确提取', () => {
  const unionSql = 'select id from t1 union all select id from t2 order by id desc limit 5;'
  const { beautified } = formatAndMinifySql(unionSql, 'sqlite', { keywordCase: 'upper', indentWidth: 2 })
  assert.equal(
    beautified,
    ['SELECT id', 'FROM t1', 'UNION ALL', 'SELECT id', 'FROM t2', 'ORDER BY id DESC', 'LIMIT 5;'].join('\n')
  )
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE t1(id INTEGER); CREATE TABLE t2(id INTEGER); INSERT INTO t1 VALUES (1); INSERT INTO t2 VALUES (2);')
    assert.deepEqual(db.prepare(beautified).all(), db.prepare(unionSql).all())
  } finally {
    db.close()
  }

  const logWithoutArrow = [
    '2026-12-01 15:01:00.123 DEBUG [main] c.e.OrderMapper - Preparing: SELECT * FROM orders WHERE id = ?',
    '2026-12-01 15:01:00.124 DEBUG [main] c.e.OrderMapper - Parameters: 42(Long)',
    '2026-12-01 15:01:00.125 INFO  [main] c.e.OrderService - finished',
  ].join('\n')
  const batch = extractAndMergeMyBatisLogs(logWithoutArrow, 'sqlite', { keywordCase: 'upper' })
  assert.equal(batch.isSuccess, true)
  assert.equal(batch.entries.length, 1)
  assert.equal(batch.entries[0].mergedSql, 'SELECT * FROM orders WHERE id = 42')
})

test('主界面支持直接粘贴文本与拖入 .sql 文件自动识别模式，以及 DDL 快捷开关与读文件异常保护', async () => {
  const v = await open('sql-formatter')
  const fileInput = v.tree().props.fileInput
  assert.ok(fileInput)
  assert.deepEqual(fileInput.extensions, ['.sql', '.log', '.txt'])

  // 1. 直接按 Ctrl+V 粘贴 DDL，自动切换到 DDL 模式并生成模型
  fileInput.onTextPaste('CREATE TABLE t_users (id BIGINT NOT NULL PRIMARY KEY, user_name VARCHAR(64) NOT NULL);')
  await tick()
  assert.equal(v.tree().props.searchBarAccessory.props.value, 'ddl')
  assert.ok(v.item('java'))
  await v.run(v.item('java'), '切换 Java MyBatis-Plus（当前：关）')
  await v.run(v.item('java'), '复制Java 模型')
  assert.match(host.clipboard.text, /@TableName\("t_users"\)/)
  assert.match(host.clipboard.text, /@TableId\("id"\)/)
  await v.run(v.item('golang'), '切换 Go GORM 标签（当前：开）')
  await v.run(v.item('golang'), '复制Go 模型')
  assert.doesNotMatch(host.clipboard.text, /gorm:/)

  // 2. 拖入 .sql 文件自动读取并切回 SQL 格式化模式
  const bridge = getDeclarativeBridge()
  const prevTransport = bridge.hostTransport
  try {
    bridge.hostTransport = {
      async call(method, params) {
        if (method === 'filesystem_read_file' && params.path === '/tmp/query.sql') {
          return { content: 'select id, name from users where active = 1' }
        }
        throw new Error('模拟读取失败')
      },
    }
    v.tree().props.onFileInput({ files: ['/tmp/query.sql'], source: 'drop' })
    await tick()
    assert.equal(v.tree().props.searchBarAccessory.props.value, 'formatter')
    assert.ok(v.item('beautified'))
    assert.match(v.text(), /FROM users/)

    // 3. 读文件失败时弹 Failure Toast 且不破坏已有结果
    v.tree().props.onFileInput({ files: ['/tmp/missing.sql'], source: 'drop' })
    await tick()
    assert.equal(host.lastToast().style, 'FAILURE')
    assert.match(host.lastToast().message, /模拟读取失败/)
    assert.ok(v.item('beautified'))
  } finally {
    bridge.hostTransport = prevTransport
  }
})

test('搜索框空态粘贴 SQL 自动识别解析且不破坏半截输入；动作面板「选择文件…」支持打开并读取本地文件', async () => {
  const v = await open('sql-formatter')
  // 1. 逐字半截输入 SELECT 与未闭合语句不会误触发错误或清空输入
  await v.search('s')
  await v.search('select')
  assert.equal(v.items()[0].props.id, 'input')
  assert.equal(v.tree().props.searchText, 'select')

  await v.search("select 'broken")
  assert.equal(v.items()[0].props.id, 'input')
  assert.equal(v.tree().props.searchText, "select 'broken")
  assert.equal(host.toasts.length, 0)

  await v.search('')
  // 2. 在空态搜索框粘贴完整 SQL / DDL 自动切换模式并生成产物
  await v.search('CREATE TABLE t_orders (id BIGINT NOT NULL PRIMARY KEY, title VARCHAR(64));')
  assert.equal(v.tree().props.searchBarAccessory.props.value, 'ddl')
  assert.ok(v.item('typescript'))
  assert.equal(v.tree().props.searchText, '')

  // 3. 切回空的 mybatis 模式，测试在搜索框粘贴多行 MyBatis 日志自动解析
  await v.dropdown('mybatis')
  assert.equal(v.items()[0].props.id, 'input')
  await v.search('==> Preparing: SELECT id FROM t_orders WHERE id = ?\n==> Parameters: 9(Long)')
  assert.ok(v.item('merged'))
  assert.match(v.text(), /WHERE id = 9/)

  // 4. 校验 filterBar 顶栏仅保留 clipboard 与 edit 两项，并通过「选择文件…」打开文件
  assert.deepEqual(
    v.tree().props.filterBar.actions.map(a => a.id),
    ['clipboard', 'edit']
  )
  await v.dropdown('formatter')
  // 先清空已载入结果到空态验证 buildEmptyStateItem 上的「选择文件…」
  const fresh = await open('sql-formatter')
  const bridge = getDeclarativeBridge()
  const prevTransport = bridge.hostTransport
  try {
    // 取消选文件不弹错
    bridge.hostTransport = {
      async call(method) {
        if (method === 'window_show_open_dialog') return { canceled: true }
        throw new Error(`unexpected ${method}`)
      },
    }
    await fresh.run(fresh.item('input'), '选择文件…')
    assert.equal(fresh.items()[0].props.id, 'input')
    assert.equal(host.toasts.length, 0)

    // 选中 .sql 文件并读取内容自动解析
    bridge.hostTransport = {
      async call(method, params) {
        if (method === 'window_show_open_dialog') return { canceled: false, filePath: '/tmp/picked.sql' }
        if (method === 'filesystem_read_file' && params.path === '/tmp/picked.sql') {
          return { content: 'SELECT id, name FROM accounts WHERE active = 1' }
        }
        throw new Error(`unexpected ${method}`)
      },
    }
    await fresh.run(fresh.item('input'), '选择文件…')
    assert.ok(fresh.item('beautified'))
    assert.match(fresh.text(), /FROM accounts/)
    assert.equal(host.lastToast().style, 'SUCCESS')
    assert.match(host.lastToast().title, /picked\.sql/)

    // List.actions 中也暴露「选择文件…」
    assert.ok(fresh.actions(null).some(a => a.props.title === '选择文件…'))
  } finally {
    bridge.hostTransport = prevTransport
  }
})
