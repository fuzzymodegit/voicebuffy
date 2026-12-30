#!/usr/bin/env node
/* Buffy Voice patch tool.
 *
 * Usage:
 *   node patch.cjs install "<Freebuff folder>" [--relaunch]
 *   node patch.cjs restore "<Freebuff folder>" [--relaunch]
 *
 * It adds voice-inject.js to electron/hosted-preload.cjs and
 * voice-bridge-main.js to electron/main.cjs inside Freebuff's
 * resources/app.asar. A clean copy of the original app.asar is kept as
 * resources/app.asar.buffy-voice-orig. Run "restore" to put it back.
 */
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')

const INJECT_PATH = path.join(__dirname, 'voice-inject.js')
const MAIN_INJECT_PATH = path.join(__dirname, 'voice-bridge-main.js')
const TARGET_PRELOAD = 'electron/hosted-preload.cjs'
const TARGET_MAIN = 'electron/main.cjs'
const MARK_PRELOAD = '__buffyVoiceLoaded'
const MARK_MAIN = 'buffy-bridge:take'

let FB_DIR = ''

// Optional bundled copy, used when present (development builds).
let asarLib = null
try {
  asarLib = require('./asar-lib.cjs')
} catch {}

function fail(message) {
  console.error('\nERROR: ' + message)
  process.exit(1)
}

function bunBinary() {
  const candidates = []
  if (/bun(\.exe)?$/i.test(path.basename(process.execPath))) candidates.push(process.execPath)
  if (FB_DIR) {
    candidates.push(path.join(FB_DIR, 'resources', 'bun', 'bun.exe'), path.join(FB_DIR, 'resources', 'bun', 'bun'))
  }
  candidates.push('bun')
  return candidates.find((candidate) => candidate === 'bun' || fs.existsSync(candidate)) || 'bun'
}

// Run the @electron/asar command line tool with Freebuff's own bun.
// The first run downloads one small helper package and caches it.
function runAsarCli(args, cwd) {
  const result = spawnSync(bunBinary(), ['x', '@electron/asar', ...args], {
    cwd: cwd || process.cwd(),
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.error) throw new Error('Could not start bun: ' + result.error.message)
  if (result.status !== 0) {
    const detail = ((result.stderr || '') + '\n' + (result.stdout || '')).trim().split('\n').slice(-3).join(' ')
    throw new Error('asar ' + args[0] + ' failed: ' + detail)
  }
  return result
}

async function unpack(asarPath, dest) {
  if (asarLib) return asarLib.extractAll(asarPath, dest)
  runAsarCli(['extract', asarPath, dest])
}

async function pack(dir, outAsar) {
  if (asarLib) return asarLib.createPackage(dir, outAsar)
  runAsarCli(['pack', dir, outAsar])
}

function readFromAsar(asarPath, file) {
  if (asarLib) {
    try {
      return asarLib.extractFile(asarPath, file).toString('utf8')
    } catch {
      return ''
    }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'buffy-voice-read-'))
  try {
    runAsarCli(['extract-file', asarPath, file], tmp)
    const out = path.join(tmp, path.basename(file))
    return fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : ''
  } catch {
    return ''
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
    } catch {}
  }
}

function resolveApp(folderArg) {
  if (!folderArg) fail('No Freebuff folder was given.')
  const given = path.resolve(folderArg)
  if (given.toLowerCase().endsWith('.asar') && fs.existsSync(given)) {
    return { appAsar: given, fbDir: path.dirname(path.dirname(given)) }
  }
  for (const candidate of [path.join(given, 'resources', 'app.asar'), path.join(given, 'app.asar')]) {
    if (fs.existsSync(candidate)) {
      const isResources = candidate.endsWith(path.join('resources', 'app.asar'))
      return { appAsar: candidate, fbDir: isResources ? given : path.dirname(given) }
    }
  }
  fail('Freebuff was not found in: ' + given + '\nLook for resources\\app.asar inside the Freebuff folder.')
}

function relaunchFreebuff(fbDir) {
  if (!fbDir) return
  let exe = null
  try {
    const files = fs.readdirSync(fbDir).filter((name) => name.toLowerCase().endsWith('.exe'))
    exe =
      files.find((name) => /^freebuff\.exe$/i.test(name)) ||
      files.find((name) => /freebuff/i.test(name) && !/uninstall|update|setup|crash/i.test(name))
  } catch {}
  if (!exe) {
    console.log('Start Freebuff yourself.')
    return
  }
  const child = spawn(path.join(fbDir, exe), [], { cwd: fbDir, detached: true, stdio: 'ignore' })
  child.unref()
  console.log('Freebuff is starting again...')
}

function isPatched(preload, main) {
  return preload.includes(MARK_PRELOAD) || main.includes(MARK_MAIN)
}

async function install(appAsar, fbDir) {
  if (!fs.existsSync(INJECT_PATH)) fail('voice-inject.js is missing next to patch.cjs.')
  if (!fs.existsSync(MAIN_INJECT_PATH)) fail('voice-bridge-main.js is missing next to patch.cjs.')
  const inject = fs.readFileSync(INJECT_PATH, 'utf8')
  const mainInject = fs.readFileSync(MAIN_INJECT_PATH, 'utf8')
  const backup = appAsar + '.buffy-voice-orig'

  const preload = readFromAsar(appAsar, TARGET_PRELOAD)
  const main = readFromAsar(appAsar, TARGET_MAIN)
  if (!preload || !main) {
    fail('This Freebuff version is missing a file the patch needs.\nBuffy Voice does not support this version yet.')
  }

  if (isPatched(preload, main)) {
    if (!fs.existsSync(backup)) {
      fail('The patch is already in app.asar, but its clean backup is missing.\nInstall Freebuff again, then run this patch again.')
    }
    fs.copyFileSync(backup, appAsar)
    console.log('Buffy Voice is already installed. Rebuilding it from the clean backup...')
  } else {
    fs.copyFileSync(appAsar, backup + '.tmp')
    fs.renameSync(backup + '.tmp', backup)
    console.log('Saved a clean backup of app.asar.')
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'buffy-voice-'))
  const tmpAsar = appAsar + '.buffy-new.asar'
  try {
    await unpack(appAsar, work)
    const additions = [
      { target: TARGET_PRELOAD, source: inject },
      { target: TARGET_MAIN, source: mainInject },
    ]
    for (const item of additions) {
      const targetPath = path.join(work, item.target)
      if (!fs.existsSync(targetPath)) throw new Error('Could not unpack ' + item.target + '.')
      const original = fs.readFileSync(targetPath, 'utf8')
      const patched = original.replace(/\s*$/, '') + '\n\n' + item.source + '\n'
      try {
        new Function('require', 'module', 'exports', '__dirname', '__filename', patched)
      } catch (error) {
        throw new Error('The patched ' + item.target + ' failed its syntax check: ' + error.message)
      }
      fs.writeFileSync(targetPath, patched, 'utf8')
    }

    for (const old of [tmpAsar, tmpAsar + '.tmp']) {
      try {
        fs.rmSync(old, { force: true })
      } catch {}
    }
    await pack(work, tmpAsar)
    if (!fs.existsSync(tmpAsar)) throw new Error('Could not build the patched app.asar.')

    const checkPreload = readFromAsar(tmpAsar, TARGET_PRELOAD)
    const checkMain = readFromAsar(tmpAsar, TARGET_MAIN)
    if (
      !checkPreload.includes(MARK_PRELOAD) ||
      !checkPreload.includes('SpeechSynthesisUtterance') ||
      !checkMain.includes(MARK_MAIN) ||
      !checkMain.includes('buffy-bridge:command')
    ) {
      throw new Error('The new app.asar did not pass its check.')
    }
    try {
      fs.copyFileSync(tmpAsar, tmpAsar + '.swap')
      fs.renameSync(tmpAsar + '.swap', appAsar)
    } catch (error) {
      throw new Error(
        'Could not replace app.asar (' + (error.code || error.message) + ').\nClose Freebuff completely, then run Install Buffy Voice again.'
      )
    }
  } finally {
    for (const leftover of [work, tmpAsar, tmpAsar + '.tmp', tmpAsar + '.swap']) {
      try {
        fs.rmSync(leftover, { recursive: true, force: true })
      } catch {}
    }
  }
  console.log('\nOK: Buffy Voice is installed. Freebuff will read new replies aloud and can talk with VoiceBuffy.')
  relaunchFreebuff(fbDir)
}

function restore(appAsar, fbDir) {
  const backup = appAsar + '.buffy-voice-orig'
  if (!fs.existsSync(backup)) {
    console.log('Buffy Voice is not installed. Nothing to remove.')
    relaunchFreebuff(fbDir)
    return
  }
  const preload = readFromAsar(appAsar, TARGET_PRELOAD)
  const main = readFromAsar(appAsar, TARGET_MAIN)
  if ((preload || main) && !isPatched(preload, main)) {
    console.log('Freebuff already has a clean app.asar (it may have updated). Removing the old backup.')
    try {
      fs.rmSync(backup, { force: true })
    } catch {}
    relaunchFreebuff(fbDir)
    return
  }
  try {
    fs.copyFileSync(backup, appAsar + '.buffy-restore')
    fs.renameSync(appAsar + '.buffy-restore', appAsar)
  } catch (error) {
    try {
      fs.rmSync(appAsar + '.buffy-restore', { force: true })
    } catch {}
    fail('Could not restore app.asar (' + (error.code || error.message) + ').\nClose Freebuff completely, then run Remove Buffy Voice again.')
  }
  try {
    fs.rmSync(backup, { force: true })
  } catch {}
  console.log('\nOK: Buffy Voice was removed. Freebuff is back to its clean copy.')
  relaunchFreebuff(fbDir)
}

async function main() {
  const args = process.argv.slice(2)
  const command = (args[0] || '').toLowerCase()
  const relaunch = args.includes('--relaunch')
  const folder = args.slice(1).find((arg) => !arg.startsWith('--'))
  const resolved = resolveApp(folder)
  FB_DIR = resolved.fbDir

  if (command === 'install') await install(resolved.appAsar, relaunch ? FB_DIR : null)
  else if (command === 'restore') restore(resolved.appAsar, relaunch ? FB_DIR : null)
  else {
    console.log('Usage: node patch.cjs install|restore "<Freebuff folder>" [--relaunch]')
    process.exitCode = 1
  }
}

main().catch((error) => fail(error && error.message ? error.message : String(error)))
