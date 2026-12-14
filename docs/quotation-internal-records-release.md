# Quotation internal records release checklist

- Apply the internal records migration only after approval. The frontend needs the new RPCs, and the updated approval mail function needs the saved submission ID. Release the database, function and frontend together; ask users to refresh old edit tabs before submitting.
- Review the migration and run `npm test` and `npm run security:check`. Use a test mailbox in an isolated environment; never replay a production request just to check delivery.
- The mail worker claims a submission before calling the relay. If delivery fails or its outcome is unknown, do not clear the claim to replay the message: the relay may already have accepted it. Check relay logs and use the existing manual contact path if needed.
- Publish the protected guide, feature list and handover updates with the release. Record the actual deployment date when publishing the draft release note, not during local review. Follow [the protected publishing procedure](quotation-guide-maintenance.md).
- After rollout, check submission, rejection and resubmission, revision history, memo-only saves, and both customer printing and the internal mail attachment. Roll back application and function versions together if necessary; retain the additive tables so recorded history is not lost.
