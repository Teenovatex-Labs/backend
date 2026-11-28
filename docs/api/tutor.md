# Tutor classes API

Owner issues: #20, #22, #24   Status: built

## Access
`tutor.classes.manage` is available to tutors and admins. Tutors can only manage their own classes; admins can manage all classes. `tutor.classes.read` is available to tutors, moderators, and admins. Tutors see their own classes; moderators and admins can read all classes. Suspended accounts cannot access these routes.

Browser clients use the API at `/api/v1/tutor/*`. Configure both `https://tutors.teenovatex.org` and `https://app.teenovatex.org` in the API's comma-separated `FRONTEND_URL` CORS allow-list.

## Routes

### `POST /api/v1/tutor/classes`
- Access: tutor or admin
- Body: `{ "title": "Design basics", "description": "A beginner-friendly design class", "status": "draft", "capacity": 30 }`
- 201: class object, including `id`, `title`, `description`, `status`, and `join_code`. A URL-safe cryptographically random `join_code` is generated when created open or changed from draft/closed to open.
- Errors: `VALIDATION_ERROR`, filter codes (`PERSONAL_INFO`, `OFF_PLATFORM`, `ABUSIVE_LANGUAGE`, `SELF_HARM`, `LINKS_NOT_ALLOWED`)
- Audit: `class.create`

### `GET /api/v1/tutor/classes` and `GET /api/v1/tutor/classes/:id`
- Access: tutor, moderator, or admin; tutors only see their own classes. Moderators do not receive join codes.
- 200 list: `{ "items": [<class>] }`; detail: `<class>`.
- Errors: `NOT_FOUND`

### `PATCH /api/v1/tutor/classes/:id`
- Access: owner tutor or admin
- Fields: `title`, `description`, `level`, `capacity`, `status`, `starts_on`, `ends_on`
- 200: updated class object. Closing or archiving a class clears its join code; reopening it generates a new code.
- Errors: `VALIDATION_ERROR`, `CAPACITY_TOO_LOW`, and content-filter codes.
- Audit: `class.update`

### `DELETE /api/v1/tutor/classes/:id`
- Access: owner tutor or admin
- Archives the class without deleting its records.
- 200: `{ "id": "<class-id>", "status": "archived" }`
- Audit: `class.archive`

### `POST /api/v1/tutor/classes/:id/join-code/regenerate`
- Access: owner tutor or admin; class must not be draft or archived.
- 200: `{ "id": "class-id", "join_code": "..." }`
- Errors: `CLASS_NOT_OPEN`, `CLASS_ARCHIVED`, `NOT_FOUND`
- Audit: `class.join_code.rotate`

### `GET|POST /api/v1/tutor/classes/:id/sessions`
- Access: tutor, moderator, or admin for reads; owner tutor or admin for writes.
- Session writes accept `starts_at`, `ends_at`, optional `meeting_url` (HTTPS only), `notes`, and `second_person_id`.
- POST example: `{ "starts_at": "2027-06-02T10:00:00.000Z", "ends_at": "2027-06-02T11:00:00.000Z", "meeting_url": "https://meet.example.com/room" }`
- 200 list: `{ "items": [<session>] }`; POST returns 201 with the created session object.
- When an adult tutor has an active student under 18 in the class, an active, verified adult different from the tutor is required: a safeguarding-cleared tutor, moderator, or admin.
- Errors: `VALIDATION_ERROR`, `CLASS_ARCHIVED`, `SECOND_PERSON_REQUIRED`, `SECOND_PERSON_INVALID`, `NOT_FOUND`, and content-filter codes.
- Audit: `class.session.create`

### `PATCH|DELETE /api/v1/tutor/classes/:id/sessions/:sessionId`
- Access: owner tutor or admin.
- PATCH returns 200 with the updated session object; DELETE returns `{ "id": "<session-id>", "deleted": true }`.
- A session with recorded attendance cannot be deleted.
- Errors: `VALIDATION_ERROR`, `CLASS_ARCHIVED`, `SECOND_PERSON_REQUIRED`, `SECOND_PERSON_INVALID`, `SESSION_HAS_ATTENDANCE`, `NOT_FOUND`, and content-filter codes.
- Audits: `class.session.update`, `class.session.delete`

### `PUT /api/v1/tutor/sessions/:id/attendance`
- Access: the owning tutor only; admins and other tutors cannot mark attendance.
- Body: `{ "attendance": [{ "user_id": "<active-enrollment-user-id>", "status": "present" }] }`; status is `present`, `absent`, or `excused`. Each member may appear once per request.
- 200: `{ "sessionId": "<session-id>", "updated": 1 }`
- Only active class enrollments may be marked. The batch is atomic.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `FORBIDDEN`, `MEMBER_NOT_ENROLLED`, `CLASS_ARCHIVED`
- Audit: `attendance.mark`

### `GET /api/v1/tutor/classes/:id/attendance`
- Access: the owning tutor only.
- 200: `{ "sessions": [{ "id": "<session-id>", "starts_at": "...", "ends_at": "..." }], "items": [{ "user": { "id": "...", "username": "...", "avatar_url": null }, "attendance": [{ "session_id": "...", "status": "present", "marked_at": "..." }], "summary": { "present": 1, "absent": 0, "excused": 0, "unmarked": 0 } }] }`
- Rows contain only active enrollments; an unmarked session has `status` and `marked_at` set to `null`.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `FORBIDDEN`

### `GET /api/v1/classes/:id/my-attendance`
- Access: the authenticated active member, with an active enrollment in the class.
- 200: `{ "class_id": "<class-id>", "attendance": [{ "session_id": "...", "starts_at": "...", "ends_at": "...", "status": "present", "marked_at": "..." }], "summary": { "present": 1, "absent": 0, "excused": 0, "unmarked": 0 } }`
- Only the requesting member's attendance is returned. Unmarked sessions have `status` and `marked_at` set to `null`.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `UNAUTHORIZED`, `MEMBERSHIP_INACTIVE`, `ACCOUNT_SUSPENDED`

### `GET /api/v1/tutor/classes/:id/progress`
- Access: the owning tutor or admin; moderators are not granted access to individual progress.
- 200: `{ "class_id": "<class-id>", "sessions_count": 4, "items": [{ "user": { "id": "...", "username": "...", "avatar_url": null }, "attendance": { "present": 1, "absent": 1, "excused": 1, "unmarked": 1, "rate": 50 }, "learn_progress": { "linked_tracks": [], "completed_lessons": 0, "track_linkage_available": false } }] }`
- Only active enrollments appear. The attendance rate is `present / (present + absent) * 100`, rounded to one decimal; excused and unmarked sessions are excluded. It is `null` when there are no present or absent marks.
- This endpoint records `class.progress.view` in the audit log.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `FORBIDDEN`

## Safeguarding limitation / Question for owner
Class sessions store only a designated `second_person_id`; the API cannot prove that the person was physically present. This enforces designation and eligibility, not presence. @Anasabubakar: Is designation-only enforcement acceptable for #20, or should #20 wait until a presence field exists?

## Issue #24 decision to flag
`Class` has no relation to Learn tracks, and #24 does not allow a schema change. To avoid exposing unrelated Learn history as class progress, `learn_progress` reports an empty linked-track set and zero completed lessons until the owner defines/adds a class-to-track mapping. @Anasabubakar: should a future schema issue add class-to-track links before this endpoint reports Learn progress?
