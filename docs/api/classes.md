# Class enrollment API

Owner issue: #21   Status: built

## Access
Member endpoints require an authenticated, active, unsuspended member account with a confirmed age of at least 13. Tutor roster changes require `tutor.classes.manage`; roster reads require `tutor.classes.read`. Tutors can access only their own classes; moderators and admins can read rosters, but only admins can manage every class. Browser clients use the API at `/api/v1`; configure both `https://tutors.teenovatex.org` and `https://app.teenovatex.org` in the API's comma-separated `FRONTEND_URL` CORS allow-list.

## Routes

### `POST /api/v1/classes/join`
- Access: active member
- Body:
  ```json
  { "join_code": "the-class-join-code" }
  ```
- 201 for a new enrollment, 200 for an existing pending or active enrollment:
  ```json
  { "id": "<enrollment-id>", "status": "pending" }
  ```
- New requests are pending tutor approval. Pending and active enrollments both reserve a seat; joins serialize against the class capacity.
- Errors: `VALIDATION_ERROR`, `UNDER_AGE`, `CLASS_NOT_FOUND`, `CLASS_FULL`, `ACCOUNT_SUSPENDED`, `MEMBERSHIP_INACTIVE`, `ONBOARDING_REQUIRED`
- Audit: `class.enrollment.request`

### `GET /api/v1/classes/mine` and `GET /api/v1/classes/:id`
- Access: active member
- 200 list: `{ "items": [{ "id": "<enrollment-id>", "status": "pending", "joined_at": "...", "class": { "id": "...", "title": "...", "description": "...", "level": null, "starts_on": null, "ends_on": null, "status": "open" } }] }`
- Detail returns the same enrollment shape. Only the authenticated member's pending or active enrollments are visible. Join codes and other members' data are not returned.
- Errors: `NOT_FOUND`, `VALIDATION_ERROR`

### `GET /api/v1/tutor/classes/:id/roster`
- Access: owner tutor, moderator, or admin
- 200: `{ "items": [{ "id": "<enrollment-id>", "status": "pending", "joined_at": "...", "user": { "id": "...", "username": "...", "avatar_url": null } }] }`
- Roster user fields are limited to username and avatar (plus the user ID needed to address roster actions); email, full name, and birth date are never returned.
- Errors: `NOT_FOUND`, `CLASS_ARCHIVED`, `VALIDATION_ERROR`

### `POST /api/v1/tutor/classes/:id/roster/:userId/approve`
- Access: owner tutor or admin
- 200: `{ "id": "<enrollment-id>", "status": "active" }`
- Notifies the member and writes `class.enrollment.approve` to the audit log.
- Errors: `NOT_FOUND`, `ENROLLMENT_NOT_FOUND`, `ALREADY_APPROVED`, `MEMBER_NOT_ELIGIBLE`, `CLASS_FULL`, `CLASS_ARCHIVED`, `VALIDATION_ERROR`

### `POST /api/v1/tutor/classes/:id/roster/:userId/remove`
- Access: owner tutor or admin
- 200: `{ "id": "<enrollment-id>", "status": "removed" }`
- Notifies the member and writes `class.enrollment.remove` to the audit log.
- Errors: `NOT_FOUND`, `ENROLLMENT_NOT_FOUND`, `CLASS_ARCHIVED`, `VALIDATION_ERROR`

## Decisions and limitations for owner review
- The current `Class` schema has no auto-approval setting, and the issue does not permit a schema change. New joins therefore always remain pending for tutor approval.
- The issue describes code-based joining; there is no class invitation model or invitation payload in the allowed schema, so this API implements join codes only.
- Class sessions record a designated second person, not physical presence. This enforces designation and eligibility, not presence. @Anasabubakar: Is designation-only enforcement acceptable for #20, or should #20 wait until a presence field exists? Follow-up issue draft: add a session presence-confirmation field and require the designated person to confirm attendance.
