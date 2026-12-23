import assert from 'node:assert/strict'
import test from 'node:test'
import {editImages, replacementPatches, scanImages} from '../image-manager.js'
import {recoveryAddress, stagingAction} from '../staging-recovery.js'

const attachment = letter => `attachments/${letter.repeat(64)}.png`
const files = [{size:10, source:attachment('a')}, {size:12, source:attachment('b')}]
const read = async file => file.source
const save = async source => source

test('replacement preserves HTML around the selected image sources', async () => {
  const html = "<figure><IMG SRC='old.jpg' ALT='old'><figcaption>Keep me</figcaption></figure>" +
    '<img src="middle.jpg"><img src=last.jpg title="keep">'
  const rows = scanImages(html)
  const patches = await replacementPatches([rows[0], rows[2]], files, read, save, 100)
  assert.equal(editImages(html, rows, patches),
    `<figure><IMG SRC='${attachment('a')}' ALT='old'><figcaption>Keep me</figcaption></figure>` +
    `<img src="middle.jpg"><img src="${attachment('b')}" title="keep">`)
  const shared = await replacementPatches(rows, files.slice(0,1), read, save, 100)
  assert.deepEqual([...shared.values()], rows.map(()=>({src:attachment('a')})))
})

test('replacement refuses responsive images, invalid batch sizes and non-disk results', async () => {
  for (const html of ['<img srcset src="old">', '<picture><img src="old"></picture>']) {
    await assert.rejects(replacementPatches(scanImages(html), files.slice(0,1), read, save, 100), /replacement/)
  }
  const rows = scanImages('<img src="old">')
  await assert.rejects(replacementPatches(rows, files, read, save, 100), /replacement/)
  await assert.rejects(replacementPatches(rows, files.slice(0,1), read, save, 9), /replacement/)
  await assert.rejects(replacementPatches(rows, files.slice(0,1), read,
    async ()=>'data:image/png;base64,AAAA', 100), /attachment/)
})

test('ambiguous outcomes require verification and unknown errors require a queue reload', () => {
  for (const error of ['uncertain', 'verification_pending']) assert.equal(stagingAction(error), 'verify')
  for (const error of ['stale', 'disk', 'network', 'pending']) assert.equal(stagingAction(error), 'reload')
  for (const error of ['auth', 'blocked']) assert.equal(stagingAction(error), 'retry')
  assert.equal(stagingAction(''), 'stage')
  assert.equal(recoveryAddress(' https://example.invalid/a.png?x=1 '), 'https://example.invalid/a.png?x=1')
  for (const url of ['http://example.invalid/a', 'https://user@example.invalid/a', 'https://example.invalid/#part', 'bad']) {
    assert.equal(recoveryAddress(url), null)
  }
})
