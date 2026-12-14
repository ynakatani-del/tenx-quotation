import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'

const formatTime = value => new Date(value).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })

async function readRecords(id) {
  const [submissions, memos] = await Promise.all([
    supabase.rpc('read_quotation_submissions', { p_quotation_id: id }),
    supabase.rpc('read_quotation_internal_memos', { p_quotation_id: id }),
  ])
  if (submissions.error || memos.error) throw new Error('Internal quotation records unavailable')
  return { submissions: submissions.data || [], memos: memos.data || [] }
}

export default function QuotationInternalRecords({ quotationId, canWrite }) {
  const [records, setRecords] = useState(null)
  const [body, setBody] = useState('')
  const [loading, setLoading] = useState(Boolean(quotationId))
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const locked = useRef(false)

  useEffect(() => {
    if (!quotationId) return
    let active = true
    readRecords(quotationId).then(data => {
      if (!active) return
      setRecords(data)
      setBody(data.memos.find(memo => memo.quotation_id === quotationId)?.body || '')
    }).catch(() => {
      if (active) setError('社内情報を読み込めませんでした。再読み込みしてお試しください。')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [quotationId])

  async function saveMemo() {
    const text = body.trim()
    if (!quotationId || !canWrite || !records || !text || locked.current) return
    if (text === records.memos.find(memo => memo.quotation_id === quotationId)?.body) return
    locked.current = true
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const { error: saveError } = await supabase.rpc('save_quotation_internal_memo', {
        p_quotation_id: quotationId, p_body: text,
      })
      if (saveError) throw saveError
      setBody(text)
      setNotice('社内メモを保存しました。承認通知は送信していません。')
      try {
        setRecords(await readRecords(quotationId))
      } catch {
        setRecords(null)
        setError('保存後の一覧更新に失敗しました。画面を再読み込みしてください。')
      }
    } catch {
      setError('社内メモを保存できませんでした。編集権限と通信状況を確認してください。')
    } finally {
      locked.current = false
      setSaving(false)
    }
  }

  const lastMemo = records?.memos.find(memo => memo.quotation_id === quotationId)
  return (
    <div className="no-print mt-4 space-y-5 rounded-xl border border-slate-200 bg-slate-50/60 p-4 text-sm">
        <section aria-labelledby="quotation-memo-heading" className="space-y-2">
          <h2 id="quotation-memo-heading" className="font-semibold">社内メモ（任意）</h2>
          <p className="text-xs text-slate-600">平文の記録です。見積金額は変わらず、お客様向けの出力にも入りません。</p>
          {!quotationId && <p>下書き保存後、見積を開いて社内メモを記録できます。</p>}
          {loading && <p role="status">社内情報を読み込んでいます…</p>}
          {notice && <p role="status" className="text-green-700">{notice}</p>}
          {error && <p role="alert" className="text-red-700">{error}</p>}
          {canWrite && records && (
            <>
              <textarea aria-labelledby="quotation-memo-heading" rows={4} maxLength={5000}
                value={body} disabled={saving} onChange={event => setBody(event.target.value)}
                placeholder="作成経緯や計算根拠を入力できます"
                className="block w-full rounded-lg border border-gray-300 bg-white p-2" />
              <button type="button" onClick={saveMemo} disabled={saving || !body.trim() || body.trim() === lastMemo?.body}
                className="rounded-lg border border-blue-200 px-3 py-2 text-blue-700 disabled:opacity-50">
                {saving ? '保存中…' : '社内メモを保存'}
              </button>
            </>
          )}
          {records?.memos.length > 0 && (
            <ul aria-label="社内メモの記録" className="space-y-2">
              {records.memos.map(memo => (
                <li key={memo.id} className="rounded-lg bg-slate-50 p-3">
                  <p className="text-xs text-slate-600">
                    {memo.quotation_number} {memo.quotation_id !== quotationId ? '（改版元）' : ''} ／ {memo.recorder_name} ／ {formatTime(memo.recorded_at)}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words">{memo.body}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="quotation-submissions-heading" className="space-y-2">
          <h2 id="quotation-submissions-heading" className="font-semibold">承認申請コメント・履歴</h2>
          {records && !records.submissions.length && <p className="text-slate-600">保存された申請履歴はありません。</p>}
          <ul aria-label="申請履歴" className="space-y-2">
            {records?.submissions.map(entry => (
              <li key={entry.id} className="rounded-lg bg-slate-50 p-3">
                <p className="text-xs text-slate-600">
                  {entry.quotation_number}（第{entry.revision_number}版{entry.quotation_id !== quotationId ? '・改版元' : ''}） ／ {entry.requester_name} ／ {formatTime(entry.submitted_at)}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words">{entry.comment || 'コメントなし'}</p>
              </li>
            ))}
          </ul>
        </section>
    </div>
  )
}
