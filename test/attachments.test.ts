import { describe, it, expect } from 'vitest'
import { Readable } from 'node:stream'
import { add, fixture, epub } from './helpers.ts'
import { receiveAttachment } from '../src/attachments.ts'
import { ImportQueue } from '../src/importer.ts'
import { invoke } from '../src/mcp.ts'
import { canonicalizeBlockDrafts } from '../src/vendor/dsh/extraction/canonicalizer.ts'

describe('document attachments', () => {
  it('attaches notes without changing source text and enforces parent/set authorization on every read', async () => {
    const { store, files } = await fixture()
    try {
      const parent = add(store),
        other = add(store, 'Other'),
        set = store.saveSet(null, 'Reading', [parent.id]),
        key = store.saveKey(null, 'Read', ['read'], [set.id])
      const source = store.read(parent.id, 0, 0, 24000)
      const note = '# Notes\n\n$$a^2+b^2=c^2$$\n' + 'text'.repeat(5000)
      const result = await receiveAttachment(store, files, parent.id, 'notes.md', Readable.from([note]))
      const ref = result.attachment.attachmentRef
      expect(store.listDocuments()).toHaveLength(2)
      expect(store.read(parent.id, 0, 0, 24000)).toEqual(source)
      expect(
        (await receiveAttachment(store, files, parent.id, 'same.md', Readable.from([note]))).duplicate,
      ).toBe(true)
      expect(store.attachments(parent.id)).toHaveLength(1)
      const found = invoke(
        store,
        key.id,
        'reader_search_passages',
        { setRef: set.id, query: 'Notes' },
        'x',
      ) as any
      expect(found.results[0]).toMatchObject({
        attachmentRef: ref,
        documentRef: parent.id,
        sourceKind: 'attachment-note',
      })
      let output = '',
        offset = 0
      for (let i = 0; i < 20; i++) {
        const r = invoke(
          store,
          key.id,
          'reader_read_attachment',
          { setRef: set.id, documentRef: parent.id, attachmentRef: ref, offset, maxChars: 2000 },
          'x',
        ) as any
        output += r.text
        if (r.nextOffset === null) break
        offset = r.nextOffset
      }
      expect(output).toBe(note)
      expect(() =>
        invoke(
          store,
          key.id,
          'reader_read_attachment',
          { setRef: set.id, documentRef: other.id, attachmentRef: ref },
          'x',
        ),
      ).toThrow()
      store.saveSet(set.id, set.name, [])
      expect(() =>
        invoke(
          store,
          key.id,
          'reader_read_attachment',
          { setRef: set.id, documentRef: parent.id, attachmentRef: ref },
          'x',
        ),
      ).toThrow()
    } finally {
      store.close()
    }
  })
  it('parses EPUB attachments in the same queue and searches PDF attachments without leaking other parents', async () => {
    const { store, files } = await fixture(),
      queue = new ImportQueue(store, files, fetch, 10)
    try {
      const parent = add(store),
        hidden = add(store, 'Hidden')
      const uploaded = await receiveAttachment(
        store,
        files,
        parent.id,
        'supplement.epub',
        Readable.from([await epub()]),
      )
      const att = store.attachment(parent.id, uploaded.attachment.attachmentRef)
      expect(att.parsed_document_id).toBeTruthy()
      expect(store.listDocuments()).toHaveLength(2)
      queue.start()
      for (let i = 0; i < 200 && store.document(att.parsed_document_id!).state !== 'ready'; i++)
        await new Promise((r) => setTimeout(r, 10))
      expect(store.document(att.parsed_document_id!).state).toBe('ready')
      const pdf = await receiveAttachment(
        store,
        files,
        parent.id,
        'supplement.pdf',
        Readable.from(['%PDF-1.7\nexample']),
      )
      const pa = store.attachment(parent.id, pdf.attachment.attachmentRef)
      expect(store.jobs().find((j) => j.documentId === pa.parsed_document_id)?.format).toBe('pdf')
      const block = canonicalizeBlockDrafts([
        { type: 'paragraph', page: 2, providerPageIndex: 1, text: 'Unique supplement content.' },
      ])
      store.publish(pa.parsed_document_id!, block)
      await receiveAttachment(store, files, hidden.id, 'private.md', Readable.from(['never show this']))
      const set = store.saveSet(null, 'Set', [parent.id]),
        key = store.saveKey(null, 'Read', ['read'], [set.id])
      const search = invoke(
        store,
        key.id,
        'reader_search_passages',
        { setRef: set.id, query: 'Unique' },
        'x',
      ) as any
      expect(search.results[0]).toMatchObject({
        documentRef: parent.id,
        attachmentRef: pa.id,
        sourceKind: 'attachment',
      })
      const read = invoke(
        store,
        key.id,
        'reader_read_attachment',
        { setRef: set.id, documentRef: parent.id, attachmentRef: pa.id },
        'x',
      ) as any
      expect(read.blocks[0].text).toContain('Unique')
      expect(read.documentRef).toBe(parent.id)
      const listed = invoke(
        store,
        key.id,
        'reader_list_attachments',
        { setRef: set.id, documentRef: parent.id },
        'x',
      ) as any
      expect(listed.items).toHaveLength(2)
      expect(JSON.stringify(listed)).not.toContain('private.md')
      expect(JSON.stringify(listed)).not.toContain(files.root)
    } finally {
      await queue.stop()
      store.close()
    }
  })
  it('rejects dangerous names, HTML, invalid file signatures and binary notes', async () => {
    const { store, files } = await fixture()
    try {
      const parent = add(store)
      for (const [name, bytes] of [
        ['../bad.md', 'bad'],
        ['bad.html', '<script>bad</script>'],
        ['bad.pdf', 'not pdf'],
        ['binary.md', '\0text'],
      ])
        await expect(
          receiveAttachment(store, files, parent.id, name, Readable.from([bytes])),
        ).rejects.toThrow()
      expect(store.attachments(parent.id)).toHaveLength(0)
    } finally {
      store.close()
    }
  })
})
