import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

test('approval function takes the comment and destination from its claim, not from the browser', async t => {
  let handler
  let claimed = false
  const sent = []
  const requestId = '00000000-0000-4000-8000-000000000001'
  globalThis.Deno = { env: { get: () => undefined }, serve: fn => { handler = fn } }
  globalThis.approvalFixture = {
    client: {
      auth: { getUser: async token => ({ data: { user: token === 'bad' ? null : { id: token, email: 'user@tenx.jp' } } }) },
      rpc: (name, args) => ({ maybeSingle: async () => {
        assert.equal(name, 'claim_quotation_submission')
        if (args.p_actor !== 'owner' || args.p_request_id !== requestId || claimed) return { data: null }
        claimed = true
        return { data: {
          quotation_id: 'test', title: 'Fixture', issue_date: '2026-01-01', requester_name: 'Requester',
          comment: '<script>INTERNAL_COMMENT</script>\nsecond line', approver_email: 'approver@tenx.jp',
          approve_token: 'approve-token', reject_token: 'reject-token',
        } }
      } }),
    },
    sent,
  }
  t.after(() => {
    delete globalThis.Deno
    delete globalThis.approvalFixture
  })
  const bundle = await build({
    entryPoints: ['supabase/functions/send-approval-email/index.ts'],
    bundle: true, write: false, format: 'esm', platform: 'node',
    plugins: [{ name: 'deterministic-transport', setup(api) {
      api.onResolve({ filter: /^npm:@supabase|\/gmail\.ts$/ }, args => ({ path: args.path, namespace: 'fixture' }))
      api.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({
        contents: args.path.startsWith('npm:')
          ? 'export const createClient = () => globalThis.approvalFixture.client'
          : `export const sendGmail = async mail => globalThis.approvalFixture.sent.push(mail);
             export const escapeHtml = value => String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');`,
      }))
    } }],
  })
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
  const body = {submission_id:requestId, screenshot_base64:'aW1hZ2U=', pdf_base64:'JVBERi0=', pdf_filename:'customer.pdf',
    comment:'FORGED_COMMENT', email:'other@example.test', internal_memo:'UNRELATED_MEMO'}
  const call = (token, data = body) => handler(new Request('http://localhost', {
    method:'POST', headers:token ? {Authorization:'Bearer '+token} : {}, body:JSON.stringify(data),
  }))
  assert.equal((await call(null)).status,401)
  assert.equal((await call('bad')).status,401)
  assert.equal((await call('someone-else')).status,409)
  assert.equal((await call('owner',{...body,submission_id:'bad'})).status,400)
  assert.equal(sent.length,0)
  assert.equal((await call('owner')).status,200)
  assert.equal((await call('owner')).status,409)
  assert.equal(sent.length,1)
  assert.equal(sent[0].to,'approver@tenx.jp')
  assert.match(sent[0].text,/INTERNAL_COMMENT/)
  assert.match(sent[0].html,/&lt;script&gt;INTERNAL_COMMENT/)
  assert.doesNotMatch(JSON.stringify(sent[0]), /FORGED_COMMENT|UNRELATED_MEMO|other@example/)
  assert.deepEqual(sent[0].attachments,[{filename:'customer.pdf',mimeType:'application/pdf',base64:'JVBERi0='}])
})
