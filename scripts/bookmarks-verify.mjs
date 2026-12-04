import { findProfiles, chooseProfile, readBookmarks } from '../lib/browser/bookmarks.js'
const env = process.env
const profile = chooseProfile(findProfiles(env))
const all = await readBookmarks(profile, {}, env)
let n = 0
const ok = (label, cond, detail) => { n += 1; console.log((cond?'✅':'❌') + ' ' + String(n).padStart(2) + '. ' + label.padEnd(22) + (detail ?? '')); if (!cond) process.exitCode = 1 }
ok('读到书签', all.count > 0, all.count + ' 个')
ok('文件夹是可见的', all.folders.length >= 4, all.folders.map((f) => f.title).join(', '))
ok('每个书签有 url', all.bookmarks.every((b) => b.url && b.url.includes(':')), all.bookmarks[0].url.slice(0, 40))
ok('每个书签有 folderPath', all.bookmarks.every((b) => typeof b.folderPath === 'string'), all.bookmarks[0].folderPath)
ok('folderPath 是 menu/…', all.bookmarks.some((b) => b.folderPath.includes('menu')), all.bookmarks[0].folderPath)
// 按真实路径过滤
const byMenu = await readBookmarks(profile, { folder: 'menu' }, env)
ok('按 menu 过滤', byMenu.count === all.count, byMenu.count + '/' + all.total)
const bySub = await readBookmarks(profile, { folder: 'Linux文档' }, env)
ok('按子文件夹过滤', bySub.count > 0 && bySub.count <= all.count, bySub.count + '/' + all.total)
const byNone = await readBookmarks(profile, { folder: 'no-such-folder' }, env)
ok('不存在的文件夹', byNone.count === 0, '0/' + byNone.total)
console.log()
console.log(all.count + ' 个书签，' + all.folders.length + ' 个文件夹')
process.exit(process.exitCode || 0)