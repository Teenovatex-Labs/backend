# Class assignments API

Owner issues: #25, #26   Status: built

## Access
Assignment management requires `tutor.classes.manage`; a tutor may manage only their own class, and admins may manage any class. Student reads require an authenticated active, unsuspended member aged 13 or older with an active enrollment. Browser clients use the API at `/api/v1/tutor/*`; configure both tutor and app origins in the API's `FRONTEND_URL` CORS allow-list.

## Routes

### `GET /api/v1/tutor/classes/:id/assignments`
- Access: owner tutor or admin.
- 200: `{ "items": [<assignment-with-resources>] }`; returns drafts, published, and closed assignments for the class.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `CLASS_ARCHIVED`, `FORBIDDEN`

### `POST /api/v1/tutor/classes/:id/assignments`
- Access: owner tutor or admin.
- Body:
  ```json
  {
    "title": "Design a poster",
    "instructions": "Create a poster that communicates the event clearly.",
    "due_at": "2027-01-01T10:00:00.000Z",
    "max_points": 100,
    "status": "draft",
    "resources": [{ "label": "Design brief", "url": "https://example.com/brief" }]
  }
  ```
- `status` defaults to `draft`. Publishing requires an open class. Resource links must use HTTPS; file uploads and file references are not accepted.
- 201: created assignment with its resource list.
- Errors: `VALIDATION_ERROR`, content-filter codes, `CLASS_NOT_OPEN`, `CLASS_ARCHIVED`, `FORBIDDEN`
- Audit: `assignment.create`

### `PATCH /api/v1/tutor/classes/:id/assignments/:assignmentId`
- Access: owner tutor or admin.
- Body: any non-empty subset of the create fields. Providing `resources` replaces the existing resource list.
- 200: updated assignment.
- Errors: `VALIDATION_ERROR`, `ASSIGNMENT_NOT_FOUND`, `ASSIGNMENT_CLOSED`, `CLASS_NOT_OPEN`, `CLASS_ARCHIVED`, `FORBIDDEN`
- Audit: `assignment.update`

### `DELETE /api/v1/tutor/classes/:id/assignments/:assignmentId`
- Access: owner tutor or admin.
- 200: closed assignment object. DELETE changes status to `closed` rather than deleting records, preserving history for later submissions.
- Errors: `ASSIGNMENT_NOT_FOUND`, `ASSIGNMENT_CLOSED`, `CLASS_ARCHIVED`, `FORBIDDEN`
- Audit: `assignment.close`

### `GET /api/v1/classes/:id/assignments`
- Access: active member with an active enrollment in the class.
- 200: `{ "items": [<published-assignment-with-resources>] }`; drafts and closed assignments are not returned. Response omits internal timestamps and class/tutor details.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `MEMBER_NOT_ELIGIBLE`, `ACCOUNT_SUSPENDED`, `MEMBERSHIP_INACTIVE`

### `POST /api/v1/classes/:id/assignments/:assignmentId/submission`
- Access: active, unsuspended member aged 13 or older with an active class enrollment.
- Body: `{ "text": "My completed work", "link": "https://example.com/work" }`; provide text, a link, or both. Links must use HTTPS.
- 201: new submission. A second POST returns `SUBMISSION_EXISTS`; use PATCH to update an existing submission.
- The server records `submitted_at` and `is_late`; submissions after the assignment due time are accepted and marked late.
- Errors: `VALIDATION_ERROR`, `ASSIGNMENT_NOT_FOUND`, `NOT_FOUND`, `MEMBER_NOT_ELIGIBLE`, `SUBMISSION_RETURNED`

### `PATCH /api/v1/classes/:id/assignments/:assignmentId/submission`
- Access: same as POST; updates only the authenticated member's own unreturned submission.
- Body: any supplied subset of `text` and `link`; at least one is required.
- 200: updated submission; the server refreshes `submitted_at` and `is_late`. PATCH requires an existing submission.
- Errors: `VALIDATION_ERROR`, `ASSIGNMENT_NOT_FOUND`, `NOT_FOUND`, `MEMBER_NOT_ELIGIBLE`, `SUBMISSION_RETURNED`

### `GET /api/v1/classes/:id/assignments/:assignmentId/submission`
- Access: same as POST; returns only the authenticated member's submission and its grade/feedback, or `{ "submission": null }`.
- Errors: `VALIDATION_ERROR`, `ASSIGNMENT_NOT_FOUND`, `NOT_FOUND`, `MEMBER_NOT_ELIGIBLE`

### `GET /api/v1/tutor/classes/:id/assignments/:assignmentId/submissions`
- Access: the owning tutor or admin.
- 200: `{ "items": [<submission-with-student-username-and-grade>] }`; does not return student email or birth date. The read is audited as `assignment.submissions.view`.
- Errors: `VALIDATION_ERROR`, `ASSIGNMENT_NOT_FOUND`, `NOT_FOUND`, `CLASS_ARCHIVED`, `FORBIDDEN`

### `PATCH /api/v1/tutor/classes/:id/assignments/:assignmentId/submissions/:submissionId/grade`
- Access: the owning tutor or admin.
- Body: `{ "points": 8, "feedback": "Good work" }`; points must be between zero and the assignment's `max_points`. Feedback passes the content filter.
- 200: the grade, with submission status `returned`. The member receives a generic notification; notification text does not include feedback.
- Errors: `VALIDATION_ERROR`, content-filter codes, `ASSIGNMENT_NOT_FOUND`, `SUBMISSION_NOT_FOUND`, `CLASS_ARCHIVED`, `FORBIDDEN`
- Audit: `grade.set`

## Decisions to flag for owner
- DELETE soft-closes an assignment rather than erasing it, to preserve a stable record for future submissions.
- Assignment resources currently support HTTPS links only; file upload/reference support remains out of scope until storage is decided.
- `max_points` accepts 1–100,000 because the issue did not set a maximum. Please confirm or adjust the upper bound.
- Late submissions are accepted and marked `is_late`; the issue did not specify whether to reject work after the deadline.
- A returned submission cannot be edited. The single grade per submission is replaced by a regrade; the issue did not specify grade-history behavior.

The tutor-chain safeguarding limitation from #20 still applies: `second_person_id` records designation, not physical presence. @Anasabubakar: Is designation-only enforcement acceptable for #20, or should #20 wait until a presence field exists? Follow-up issue draft: add a session presence-confirmation field and require the designated person to confirm attendance.
