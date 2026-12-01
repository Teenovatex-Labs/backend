# Access API

Owner issue: #17   Status: built

## Access
Admin only (`access.manage`). Invitations are sent to the invited email address and expire after 14 days.

## Routes

### `GET /api/v1/admin/access`
- Access: admin
- 200: `{ "items": [{ "id": "user-id", "email": "tutor@example.com", "role": "tutor", "status": "active" }], "pending_invites": [{ "id": "invite-id", "email": "partner@example.com", "role": "partner", "status": "pending", "expires_at": "2027-01-01T00:00:00.000Z" }] }`
- Status is `suspended` for currently suspended users, `pending` for unverified/non-active users, and `active` otherwise.

### `POST /api/v1/admin/access/invites`
- Access: admin
- Body: `{ "email": "tutor@example.com", "role": "tutor" }` (`role` is `tutor` or `partner`)
- 201: invitation metadata; the raw token is never returned by the API.
- Errors: `VALIDATION_ERROR`, `ACCOUNT_EXISTS`, `INVITE_EXISTS`, `EMAIL_FAILED`
- Audit: `access.invite`

### `DELETE /api/v1/admin/access/invites/:id`
- Access: admin
- 200: `{ "id": "invite-id", "revoked_at": "2027-01-01T00:00:00.000Z" }`
- Errors: `NOT_FOUND`, `INVITE_UNAVAILABLE`
- Audit: `access.revoke`

Invitations are single-use, email-bound, and accepted through `/api/v1/auth/register` or verified Google sign-in. Password registration applies the tutor/partner role only after email verification. Acceptance is audited as `access.accept`.
