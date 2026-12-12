import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values: { install, preview, tablet } } = parseArgs({ options: {
  install: { type: 'boolean' }, preview: { type: 'boolean' }, tablet: { type: 'boolean' }
} })
if (tablet && preview) throw new Error('请单独构建平板打包器。')
const env = process.env
const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT
if (!sdk) throw new Error('请将 ANDROID_HOME 指向 Android SDK。')
const tools = join(sdk, 'build-tools', '35.0.0')
const platform = join(sdk, 'platforms', 'android-35', 'android.jar')
const exe = process.platform === 'win32' ? '.exe' : ''
const aapt = join(tools, 'aapt2' + exe)
const align = join(tools, 'zipalign' + exe)
const adb = join(sdk, 'platform-tools', 'adb' + exe)
if (![aapt, align, platform].every(existsSync)) throw new Error('请安装 SDK Platform 35 和 Build Tools 35.0.0。')

const root = import.meta.dirname
const project = tablet ? join(root, 'tablet') : root
const out = join(project, 'out')
const apk = join(out, tablet ? 'PrismBuilder.apk' : preview ? 'PrismRTS-preview.apk' : 'PrismRTS.apk')
const version = JSON.parse(readFileSync(join(root, '..', 'package.json'))).version
const code = String(Math.floor((Date.now() - Date.UTC(2025, 0)) / 1000))
const game = 'com.miruo.prismrts'
const app = tablet ? 'com.miruo.prismbuilder' : game
const id = preview ? app + '.preview' : app
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
const signer = (...args) => run('java', '-jar', join(tools, 'lib', 'apksigner.jar'), ...args)
const files = (dir, suffix) => readdirSync(dir, {recursive: true})
  .filter(f => f.endsWith(suffix)).map(f => join(dir, f))

function keyForBuild(work) {
  // Only development builds get an auto-generated key. Never replace an explicit key.
  if (!preview && env.PRISM_KEYSTORE) {
    const key = resolve(env.PRISM_KEYSTORE)
    if (!existsSync(key) || !env.PRISM_STORE_PASSWORD) throw new Error('请检查签名文件路径和密码。')
    return key
  }
  env.PRISM_STORE_PASSWORD = 'android'
  const dir = preview ? work : join(homedir(), '.android')
  const key = join(dir, 'prism-tablet.p12')
  if (!existsSync(key)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    run('keytool', '-genkeypair', '-keystore', key, '-storetype', 'PKCS12',
      '-storepass:env', 'PRISM_STORE_PASSWORD', '-alias', 'prism',
      '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000',
      '-dname', 'CN=Prism RTS Development')
    chmodSync(key, 0o600)
    if (!preview) console.log('已生成本地开发签名，请私下备份', key)
  }
  return key
}

function compile(source, work, packageId, number, assets, label) {
  const path = name => join(work, name)
  const classes = path('classes'), generated = path('generated')
  mkdirSync(classes, {recursive: true})
  mkdirSync(generated)
  const raw = path('raw.apk')
  let manifest = join(source, 'AndroidManifest.xml')
  if (label) {
    const xml = readFileSync(manifest, 'utf8').replace('android:label="碎片战争"', 'android:label="' + label + '"')
    manifest = path('AndroidManifest.xml')
    writeFileSync(manifest, xml)
  }
  run(aapt, 'compile', '--dir', join(source, 'res'), '-o', path('res.zip'))
  run(aapt, 'link', '-I', platform, '--manifest', manifest, '--java', generated,
    '--version-code', number, '--version-name', version + '.' + number,
    '--rename-manifest-package', packageId, ...(assets ? ['-A', assets] : []),
    '-o', raw, path('res.zip'))
  run('javac', '-encoding', 'UTF-8', '-source', '8', '-target', '8', '-Xlint:-options',
    '-bootclasspath', join(tools, 'core-lambda-stubs.jar') + delimiter + platform, '-d', classes, ...files(join(source, 'src'), '.java'), ...files(generated, '.java'))
  run('java', '-cp', join(tools, 'lib', 'd8.jar'), 'com.android.tools.r8.D8',
    '--release', '--min-api', '26', '--lib', platform, '--output', work, ...files(classes, '.class'))
  run('jar', '--update', '--no-manifest', '--file', raw, '-C', work, 'classes.dex')
  return raw
}

function tabletAssets(work) {
  // Both native templates are unsigned and contain no game data or signing material.
  const assets = join(work, 'assets')
  mkdirSync(assets)
  for (const local of [true, false]) {
    const name = local ? 'local' : 'standard'
    const template = compile(root, join(work, name), local ? game + '.local' : game,
      '123456789', null, local ? '碎片战争·本地' : null)
    renameSync(template, join(assets, name + '.zip'))
  }
  run('jar', '--create', '--no-manifest', '--file', join(assets, 'game.zip'),
    '-C', join(root, '..', 'dist'), '.')
  return assets
}

function verifyTablet(work, assets) {
  const testKey = join(work, 'test.p12'), testApk = join(work, 'test.apk')
  run('keytool', '-genkeypair', '-keystore', testKey, '-storetype', 'PKCS12', '-storepass', 'android',
    '-alias', 'prism', '-keyalg', 'RSA', '-keysize', '2048', '-dname', 'CN=Temporary test')
  const test = join(work, 'test')
  mkdirSync(test)
  run('javac', '-encoding', 'UTF-8', '-d', test, '-cp', join(work, 'classes'),
    join(project, 'test', 'TabletBuildTest.java'))
  run('java', '-cp', test + delimiter + join(work, 'classes'), 'com.miruo.prismbuilder.TabletBuildTest',
    testKey, join(assets, 'local.zip'), join(assets, 'game.zip'), testApk)
  run(align, '-c', '4', testApk)
  signer('verify', '--verbose', testApk)
  const info = execFileSync(aapt, ['dump', 'badging', testApk], { encoding: 'utf8' })
  if (!info.includes("name='" + game + ".local' versionCode='234567890'") ||
      info.includes('uses-permission:')) throw new Error('平板生成的 APK 校验失败。')
}

function build(work) {
  const assets = tablet ? tabletAssets(work) : join(root, '..', 'dist')
  const raw = compile(project, work, id, code, assets, preview ? '碎片战争·预览' : null)
  if (tablet) verifyTablet(work, assets)
  const aligned = join(work, 'aligned.apk'), signed = join(work, 'signed.apk')
  run(align, '-f', '4', raw, aligned)
  const key = keyForBuild(work)
  signer('sign', '--ks', key, '--ks-key-alias', 'prism', '--ks-pass', 'env:PRISM_STORE_PASSWORD',
    '--v4-signing-enabled', 'false', '--out', signed, aligned)
  signer('verify', '--verbose', '--print-certs', signed)
  run(align, '-c', '4', signed)
  const info = execFileSync(aapt, ['dump', 'badging', signed], {encoding: 'utf8'})
  const permissions = [...info.matchAll(/^uses-permission: name='([^']+)'/gm)].map(match => match[1])
  if (!info.includes("package: name='" + id + "'") ||
      !info.includes("launchable-activity: name='" + app + ".MainActivity'") ||
      permissions.join() !== (tablet ? 'android.permission.REQUEST_INSTALL_PACKAGES' : '')) throw new Error('请检查包名、启动入口或应用权限。')
  renameSync(signed, apk)
  console.log('APK', apk, '\nSHA-256', createHash('sha256').update(readFileSync(apk)).digest('hex'))
}

function installOnDevice() {
  if (!existsSync(adb)) throw new Error('APK 已生成。安装到设备需要 SDK Platform Tools。')
  const devices = execFileSync(adb, ['devices'], { encoding: 'utf8' }).trim().split(/\r?\n/).slice(1)
    .map(line => line.split(/\s+/)).filter(([serial]) => !env.ANDROID_SERIAL || serial === env.ANDROID_SERIAL)
  if (devices.length !== 1 || devices[0][1] !== 'device') {
    throw new Error('APK 已生成。请连接并授权一台设备，多台设备时设置 ANDROID_SERIAL。')
  }
  const [serial] = devices[0]
  run(adb, '-s', serial, 'install', '-r', apk)
  // Activity Manager can report a timeout and still exit with status 0.
  const result = execFileSync(adb, ['-s', serial, 'shell', 'am', 'start', '-W', '-n',
    id + '/' + app + '.MainActivity'], { encoding: 'utf8' })
  process.stdout.write(result)
  if (!/^Status:\s*ok\s*$/m.test(result)) throw new Error('安装成功，但未能确认游戏已启动。请在平板上打开应用检查。')
}

mkdirSync(out, { recursive: true })
const work = mkdtempSync(join(out, 'build-'))
try {
  build(work)
} finally {
  rmSync(work, { recursive: true, force: true })
}
if (install) installOnDevice()
