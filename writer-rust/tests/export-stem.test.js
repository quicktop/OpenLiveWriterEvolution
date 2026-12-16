import {test} from 'node:test'
import assert from 'node:assert/strict'
import {exportStem} from '../preferences.js'
test('file names expand date title and hash without path separators',()=>{
 assert.equal(exportStem('{date}-{title}-{hash}','attachments/12345678901234.png','中文/測試',new Date(2026,0,1)),'20260101-中文-測試-123456789012')
 assert.equal(exportStem('clipboard','a.png'),'clipboard')
})
