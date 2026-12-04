# Access API

Owner issues: #17, #129   Status: built (tutor and partner two-admin vetting complete)

## Access
Admin only (`access.manage`). Invitations are sent to the invited email address and expire after 14 days.

For `tutor` and `partner` access, accepting an invitation with a verified email (or requesting an upgrade for an existing verified member) creates a pending role approval request rather than granting the role immediately. Two **different** admins must approve the request after required safeguarding vetting checks are recorded:
1. Photo ID check metadata (`type`, `checked_at`, `checked_by`) — **no copy or image of the ID is stored**.
2. At least two references, including at least one adult who knows the candidate.
3. Code-of-conduct acceptance.
4. Optional police clearance — permitted **only** for tutors aged 18 or over; it does not apply to partners.

The second approving admin must not be the first approver or the admin who recorded or checked the vetting checks.

## Routes

### `GET /api/v1/admin/access`
- Access: admin (`access.manage`)
- 200:
  ```json
  {
    "items": [{ "id": "user-id", "email": "tutor@example.com", "role": "tutor", "status": "active" }],
    "pending_invites": [{ "id": "invite-id", "email": "partner@example.com", "role": "partner", "status": "pending", "expires_at": "2027-01-01T00:00:00.000Z" }],
    "pending_approvals": []
  }
  ```
- Status is `suspended` for currently suspended users, `pending` for unverified/non-active users, and `active` otherwise.

### `POST /api/v1/admin/access/invites`
- Access: admin (`access.manage`)
- Body: `{ "email": "tutor@example.com", "role": "tutor" }` (`role` is `tutor` or `partner`)
- 201: invitation metadata (`approval_id` is included for both roles); the raw token is never returned by the API.
- Errors: `VALIDATION_ERROR`, `ACCOUNT_EXISTS`, `INVITE_EXISTS`, `EMAIL_FAILED`
- Audit: `access.invite`

### `DELETE /api/v1/admin/access/invites/:id`
- Access: admin (`access.manage`)
- 200: `{ "id": "invite-id", "revoked_at": "2027-01-01T00:00:00.000Z" }`
- Errors: `NOT_FOUND`, `INVITE_UNAVAILABLE`
- Audit: `access.revoke` (and `role_approval.reject` if an open approval request was attached)

### `GET /api/v1/admin/access/approvals`
- Access: admin (`access.manage`)
- Query: optional `status` (`pending` | `first_approved` | `approved` | `rejected`) and `role` (`tutor` | `partner`)
- 200: `{ "items": [ ... ] }`

### `POST /api/v1/admin/access/approvals`
- Access: admin (`access.manage`)
- Body: `{ "user_id": "uuid", "role": "tutor" }` or `{ "user_id": "uuid", "role": "partner" }`
- 201: created `RoleApprovalRequest` in `pending` state for an existing verified, active/non-removed member. Existing partner accounts with a missing or unapproved profile may request partner approval again.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `EMAIL_NOT_VERIFIED`, `ACCOUNT_REMOVED`, `ALREADY_HAS_ROLE`, `APPROVAL_EXISTS`
- Audit: `role_approval.request`

### `GET /api/v1/admin/access/approvals/:id`
- Access: admin (`access.manage`)
- 200: full `RoleApprovalRequest` with `candidate` summary and `vetting` check metadata (no ID image/copy).
- Errors: `NOT_FOUND`

### `PUT /api/v1/admin/access/approvals/:id/vetting`
- Access: admin (`access.manage`)
- Body:
  ```json
  {
    "photo_id": {
      "type": "passport",
      "checked_at": "2026-12-01"
    },
    "references": [
      {
        "name": "Ada Lovelace",
        "relationship": "Department head",
        "contact": "ada@example.org",
        "is_adult": true
      },
      {
        "name": "Grace Hopper",
        "relationship": "Colleague",
        "contact": "grace@example.org",
        "is_adult": true
      }
    ],
    "code_of_conduct": {
      "accepted": true,
      "accepted_at": "2026-12-01"
    },
    "police_clearance": {
      "checked_at": "2026-12-01",
      "note": "Verified clean"
    }
  }
  ```
  `photo_id.checked_by` is optional (defaults to the caller) and must be an admin account. `police_clearance` is optional and allowed only for tutors aged 18+.
- 200: updated `RoleApprovalRequest` including `vetting` metadata.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `SELF_VETTING_FORBIDDEN`, `BAD_STATE`, `INVALID_CHECKER`, `AGE_UNKNOWN`, `POLICE_CLEARANCE_NOT_ELIGIBLE`
- Audit: `role_approval.vetting_recorded` (logs non-sensitive check metadata only)

### `POST /api/v1/admin/access/approvals/:id/approve`
- Access: admin (`access.manage`)
- Transitions `pending` -> `first_approved` (first admin) or `first_approved` -> `approved` (second, different admin). The second admin must also differ from the admin who recorded or checked vetting. When transitioning to `approved` for a verified, non-removed user, the target role is applied immediately (`applied_at` is set); partner profiles are created or approved at this point. If an invitation has not yet been accepted, the role and partner profile are applied upon verified email acceptance.
- 200: updated `RoleApprovalRequest`
- Errors: `NOT_FOUND`, `SELF_APPROVAL_FORBIDDEN`, `VETTING_REQUIRED`, `VETTING_INCOMPLETE`, `SECOND_ADMIN_REQUIRED`, `ALREADY_APPROVED`, `BAD_STATE`
- Audit: `role_approval.first_approve`, `role_approval.second_approve`, `role_approval.apply`

### `POST /api/v1/admin/access/approvals/:id/reject`
- Access: admin (`access.manage`)
- Body: `{ "reason": "References could not be verified" }`
- 200: updated `RoleApprovalRequest` (`status: "rejected"`), revoking any unused linked invitation.
- Errors: `VALIDATION_ERROR`, `NOT_FOUND`, `BAD_STATE`
- Audit: `role_approval.reject`

## Invitation Acceptance
Invitations are single-use, email-bound, and accepted through `/api/v1/auth/register` + `/api/v1/auth/verify-email` or verified Google sign-in (`/api/v1/auth/google`).
- For `tutor` and `partner` invitations, the user keeps the `member` role on acceptance until vetting checks and two-admin approval are complete (unless both approvals already completed prior to acceptance). Acceptance is audited as `access.accept`.
- Direct single-admin assignment of `tutor` or `partner` via `POST /api/v1/admin/users/:id/role` is blocked (`409 VETTING_REQUIRED`). Revoking a role back to `member` remains permitted and audited.

## New error codes
| Code | Status | When |
|---|---|---|
| `APPROVAL_EXISTS` | 409 | An open approval request already exists for that user and role |
| `EMAIL_NOT_VERIFIED` | 409 | Candidate member has not verified their email address |
| `ACCOUNT_REMOVED` | 409 | Removed account cannot receive a role upgrade |
| `ALREADY_HAS_ROLE` | 409 | Member already holds the requested role |
| `SELF_VETTING_FORBIDDEN` | 403 | Admin attempts to record vetting checks for themselves |
| `SELF_APPROVAL_FORBIDDEN` | 403 | Admin attempts to approve their own role request |
| `INVALID_CHECKER` | 422 | Specified `photo_id.checked_by` is not an admin user |
| `AGE_UNKNOWN` | 422 | Birth date is unknown when checking 18+ eligibility for police clearance |
| `POLICE_CLEARANCE_NOT_ELIGIBLE` | 422 | Police clearance recorded for an under-18 or non-tutor candidate |
| `VETTING_REQUIRED` | 409 | Approval attempted before vetting checks are recorded, or direct `setRole` to `tutor` or `partner` |
| `VETTING_INCOMPLETE` | 409 | Stored vetting record fails completeness requirements |
| `SECOND_ADMIN_REQUIRED` | 403 | Second approval attempted by the first approver or the vetting admin |
| `ALREADY_APPROVED` | 409 | Approval attempted on an already-approved request |
| `BAD_STATE` | 409 | Action is invalid for the request's current status |
