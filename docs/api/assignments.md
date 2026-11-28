# Class assignments API

Owner issue: #25   Status: built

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

## Decisions to flag for owner
- DELETE soft-closes an assignment rather than erasing it, to preserve a stable record for future submissions.
- Assignment resources currently support HTTPS links only; file upload/reference support remains out of scope until storage is decided.
- `max_points` accepts 1–100,000 because the issue did not set a maximum. Please confirm or adjust the upper bound.

The tutor-chain safeguarding limitation from #20 still applies: `second_person_id` records designation, not physical presence. @Anasabubakar: Is designation-only enforcement acceptable for #20, or should #20 wait until a presence field exists? Follow-up issue draft: add a session presence-confirmation field and require the designated person to confirm attendance.
