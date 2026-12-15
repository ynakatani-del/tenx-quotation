# Quotation approval mail transition plan

**Status: review only.** Production uses the shared Gmail relay. The company-managed Resend sending subdomain has been registered for evaluation, but DNS verification, test delivery, and production cutover are not complete. This change does not alter runtime code, routing, DNS, or secrets. Keep the existing Gmail relay and sender settings intact.

## Scope and intended routing

| Event | Current path | Candidate |
| --- | --- | --- |
| Initial request and resubmission | `send-approval-email` → Gmail relay; one selected approver | Same path up to the transport boundary; Resend only when explicitly enabled |
| Approval and return/rejection results | `process-approval` or `notify-requester` → quotation result mail helper → Gmail relay; existing requester destination | Same result, recipient and action semantics; only the transport changes |
| Registration, onboarding and other applications | Existing shared relay and account-notification paths | Out of scope; leave unchanged |

Preserve the existing subject, body, links, approval tokens, PDF attachment and inline preview where applicable. The internal approval request may include its existing submission comment in the email body; the internal memo stays out of mail, and neither belongs in the quote PDF or other customer-facing data. Do not change who may submit, approve or return a quotation. Do not add a distinct rejection status if an existing entry point already maps to the return workflow.

Use a company-controlled send-only subdomain with a non-personal sender identity. Do not enable receiving or add a reply workflow. The goal is to stop using a person's Gmail identity for these messages, not to guarantee what avatar every mail client shows. Leave unrelated company mail DNS and the current relay untouched.

## Reliability and operations

- Keep the switch scoped to quotation approval mail, defaulting to Gmail. Select exactly one provider per event, and record that choice before attempting delivery. Do not shadow-send or switch a timed-out event to the other provider automatically.
- Use a persistent uniqueness constraint and atomic claim for each delivery. Requests use the saved submission ID; resubmissions have new IDs. Results need a durable transition event ID shared by email-link and in-app callers, not a quotation ID or action alone. Preserve the current request claim; do not assume the result path already has request-equivalent deduplication.
- When using Resend, reuse the same idempotency key and payload for retries inside its documented window. An expired key or an ambiguous delivery requires reconciliation; do not reset the claim or automatically resend. Keep transport states separate from approval state: accepted is not delivered.
- Record event ID, route, status and provider message ID where available. Distinguish rejected, uncertain and accepted attempts; use delivery/bounce events or the provider dashboard for follow-up. Provide operators with a failure signal without logging recipient values, body, PDF, tokens or secrets. If delivery is uncertain, confirm in provider records before any manual action.
- Keep credentials in a server-side secret manager. Use send-only, domain-scoped credentials if available, separate isolated test and production credentials, and document access, rotation, revocation and ownership privately. Do not store values, actual recipients, DNS records or administrator details in this repository.
- Roll back by routing **new** events to the unchanged Gmail path. Reconcile in-flight events under their original provider and verify no duplicate sends. Preserve pending approval links and history; do not replay accepted or uncertain messages during rollback.

## Verification gates

1. Before any implementation or sending test, confirm the company-provided subdomain is verified in the provider dashboard and review sender authentication without touching the existing mail DNS. No changes are authorized by this PR.
2. With fake recipients and stubbed transports, compare request, resubmission, approval and return/rejection. Check recipient, subject, text/HTML, inline preview, attachment, links, and the exclusion of internal data from customer artifacts. Exercise both result entry points.
3. Test concurrent claims, timeout after provider acceptance, verification failure, rollback with in-flight events, and the unchanged default Gmail and account-notification paths. Check results using provider acceptance and delivery separately.
4. Only after separate approval, use controlled isolated mailboxes to verify headers, sender identity, rendering and delivery. Do not send to business users. Do not treat a logo or avatar as a release gate.
5. The in-app administrator handover draft is reviewed locally from its protected workspace, never in this public repository. Publish it to the existing private handover location only after separately approved release; no user-facing release-history entry is due for this review.

Provider references: [domain verification](https://resend.com/docs/dashboard/domains/introduction), [send API](https://resend.com/docs/api-reference/emails/send-email), [idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys).
