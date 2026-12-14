import { createClient } from 'npm:@supabase/supabase-js@2'
import { escapeHtml, sendGmail } from '../_shared/gmail.ts'
import { isCompanyEmail } from '../_shared/company-email.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const jsonResponse = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { ...corsHeaders, 'Content-Type': 'application/json' },
})

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405)

  try {
    const token = req.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1]
    if (!token) return jsonResponse({ error: 'Unauthorized' }, 401)
    const url = Deno.env.get('SUPABASE_URL')!
    const auth = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!)
    const { data: { user }, error: authError } = await auth.auth.getUser(token)
    if (authError || !user) return jsonResponse({ error: 'Unauthorized' }, 401)
    if (!isCompanyEmail(user.email) || (user.banned_until && Date.parse(user.banned_until) > Date.now())) {
      return jsonResponse({ error: 'Forbidden' }, 403)
    }

    const { submission_id, screenshot_base64, pdf_base64, pdf_filename } = await req.json()
    const hasAttachment = typeof screenshot_base64 === 'string' && screenshot_base64.length > 0
      && typeof pdf_base64 === 'string' && pdf_base64.length > 0
    if (typeof submission_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(submission_id)) {
      return jsonResponse({ error: 'Submission ID required' }, 400)
    }

    const supabase = createClient(
      url,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    const { data: q, error: claimError } = await supabase.rpc('claim_quotation_submission', {
      p_request_id: submission_id, p_actor: user.id,
    }).maybeSingle()
    if (claimError) throw claimError
    if (!q || !isCompanyEmail(q.approver_email)) return jsonResponse({ error: 'No eligible notification for this submission' }, 409)

    const appUrl = (Deno.env.get('APP_URL') || 'https://tenx-quotation.pages.dev').replace(/\/$/, '')
    const detailUrl = `${appUrl}/quotations/${q.quotation_id}/print`
    const historyUrl = `${appUrl}/quotations/${q.quotation_id}/edit`
    const approveUrl = `${appUrl}/approval-action?token=${q.approve_token}&action=approve`
    const rejectUrl = `${appUrl}/approval-action?token=${q.reject_token}&action=reject`
    const requesterName = q.requester_name
    const title = q.title || q.quotation_number || '見積書'
    const subject = `【見積承認依頼】${requesterName}_${title}`
    const safeRequester = escapeHtml(requesterName)
    const safeTitle = escapeHtml(title)
    const commentHtml = q.comment
      ? `<p style="margin:0 0 16px;font-size:14px;"><strong>承認者へのコメント（社内用）</strong><br>${escapeHtml(q.comment).replace(/\r?\n/g, '<br>')}</p>`
      : ''

    const html = `<!doctype html>
<html lang="ja"><body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,'Noto Sans JP',sans-serif;color:#202124;">
  <div style="max-width:840px;margin:0 auto;background:#fff;border:1px solid #dadce0;border-radius:12px;padding:24px;">
    <p style="margin:0 0 18px;font-size:15px;"><strong>${safeRequester}</strong>さんから見積承認依頼が届きました。見積書をご確認ください。</p>
    ${commentHtml}
    ${hasAttachment ? `<p style="margin:0 0 16px;color:#555;font-size:13px;">見積書PDFを添付しています。本文でも全ページを確認できます。</p>
    <a href="${detailUrl}" style="text-decoration:none;">
      <img src="cid:quotation-preview" alt="${safeTitle}" style="display:block;width:100%;max-width:796px;height:auto;margin:0 auto;border:1px solid #dadce0;">
    </a>` : '<p>添付プレビューを生成できなかったため、アプリで見積書をご確認ください。</p>'}
    <div style="text-align:center;margin:24px 0 18px;">
      <a href="${detailUrl}" style="display:inline-block;background:#1a73e8;color:#fff;text-decoration:none;font-weight:bold;padding:13px 42px;border-radius:6px;">見積の詳細を確認する</a>
      <p><a href="${historyUrl}">社内の申請履歴を開く</a></p>
    </div>
    <div style="text-align:center;margin:0 0 8px;">
      <a href="${approveUrl}" style="display:inline-block;background:#188038;color:#fff;text-decoration:none;font-weight:bold;padding:12px 34px;border-radius:6px;margin:4px 6px;">承認する</a>
      <a href="${rejectUrl}" style="display:inline-block;background:#d93025;color:#fff;text-decoration:none;font-weight:bold;padding:12px 34px;border-radius:6px;margin:4px 6px;">差し戻す</a>
    </div>
    <p style="margin:14px 0 0;color:#777;font-size:12px;text-align:center;">承認・差し戻しボタンは一度のみ有効です。</p>
  </div>
</body></html>`

    await sendGmail({
      to: q.approver_email,
      subject,
      text: `${requesterName}さんから見積承認依頼が届きました。\n${q.comment ? `承認者へのコメント（社内用）: ${q.comment}\n` : ''}詳細: ${detailUrl}`,
      html,
      senderName: '10X RFQ',
      inlineImages: hasAttachment ? [{
        cid: 'quotation-preview',
        filename: 'quotation-preview.jpg',
        mimeType: 'image/jpeg',
        base64: screenshot_base64,
      }] : [],
      attachments: hasAttachment ? [{
        filename: typeof pdf_filename === 'string' && pdf_filename ? pdf_filename : `${q.issue_date || ''}_${title}_10X.pdf`,
        mimeType: 'application/pdf',
        base64: pdf_base64,
      }] : [],
    })

    return jsonResponse({ success: true })
  } catch (error) {
    console.error('send-approval-email error:', error)
    return jsonResponse({ error: 'Approval notification failed' }, 500)
  }
})
