# Partner impact API

## `GET /api/v1/partner/impact`

- Access: authenticated partner with an approved partner profile, or admin, with `partner.read`.
- Audit: every authenticated request writes `partner.view` with the requesting user and endpoint, including requests denied by the permission gate.
- Response contains only aggregate metrics and country labels; it never includes member identifiers, contact details, ages, birth dates, city/location fields, or free-text content.

Example response (the `monthly` array below is abbreviated; the API returns all 12 months):

```json
{
  "period": { "from_month": "2025-12", "to_month": "2026-11" },
  "suppression_threshold": 10,
  "totals": {
    "members_joined": 120,
    "labs_created": 35,
    "lessons_completed": 540,
    "events_held": 8,
    "classes_run": 12
  },
  "monthly": [
    {
      "month": "2026-11",
      "members_joined": 10,
      "labs_created": 3,
      "lessons_completed": 42,
      "events_held": 1,
      "classes_run": 2
    }
  ],
  "countries": [
    { "country": "Ghana", "member_count": 12, "suppressed": false },
    { "country": "Nigeria", "member_count": null, "suppressed": true }
  ]
}
```

The period is the current UTC calendar month plus the preceding 11 months; `totals` sum that same period. Counts are bucketed by UTC calendar month. Members are member-role accounts created in the period, labs are non-hidden projects created in the period, lessons are completed by member-role accounts, events are counted when their start time has passed, and a class is counted in a month when it had at least one session start in that month.

Country cohorts count distinct active member accounts linked to a used invitation for an accepted, non-test application. Counts below `partner_min_cohort_size` (default 10; minimum 10) return `member_count: null` and `suppressed: true`; counts at or above the threshold are shown. Existing members and admin-invited members without an application country are not included in this breakdown because the User model does not store country.

## Safeguarding decisions to confirm

- The issue did not specify the trend window; this implementation uses a rolling 12-calendar-month window and totals over that same window.
- “Labs created,” “events held,” and “classes run” are defined as non-hidden projects created, events whose start time has passed, and distinct classes with a session start in the month, respectively.
- The only available country source is the accepted application’s `country` field; country counts therefore exclude members without a linked application.

## Partner profiles and partner-view audit

Admin access uses `access.manage`.

### `GET /api/v1/partner/me`

- Access: authenticated partner with an approved profile.
- Returns only the partner's own organization, kind and approval time.
- A missing or unapproved profile returns `403 PARTNER_PROFILE_REQUIRED`.
- Every request is recorded as `partner.view`, including denied requests.

### Admin partner profiles

- `GET /api/v1/admin/partners` returns partner profiles with their account username/email, organization, kind and approval metadata.
- `PATCH /api/v1/admin/partners/:userId` accepts a non-empty subset of `{ "organization": "Example Foundation", "kind": "grant_maker" }`. Edits are audited as `partner.profile.update`.
- `POST /api/v1/admin/partners/:userId/approve` approves a profile only when the approving admin differs from the admin who issued the partner invitation. Approval is audited as `partner.profile.approve`.
- A partner profile is created when a partner invitation is accepted. Pending profiles are blocked from partner endpoints, and the admin role-change endpoint cannot assign the partner role without an approved profile.
- Existing partner accounts receive a pending profile during migration and require approval before using partner endpoints.

### `GET /api/v1/admin/partner-views`

- Returns only `partner.view` records, newest first, with `limit` (default 20, maximum 100) and `cursor` pagination.
- Each item includes the actor ID, username/email when the account still exists, endpoint and timestamp. The endpoint does not expose unrelated audit records.
- Access and reads of this administrative data are audited separately.

## Safeguarding limitation / owner confirmation

- Partner invite creation supplies no organization or kind, so a newly accepted profile defaults to `organization: "Unspecified"` and `kind: "other"` until an admin updates it. This is a safe placeholder, not a verified organization classification.
- The second-admin rule is enforced by requiring an approver distinct from the invite creator. There is no structured record of the required identity/reference/code-of-conduct checks in this scope; those checks still need the documented safeguarding process and owner review before merge.

## Partner inquiries and giving intent

### `POST /api/v1/partner/inquiries`

- Access: authenticated partner with `partner.read` and an approved profile.
- Body:
  ```json
  {
    "kind": "grant",
    "message": "We would like to discuss supporting the next learning cohort.",
    "intended_amount_usd": "about 5000"
  }
  ```
- `kind` is one of `grant`, `sponsorship`, `investment` or `other`. `intended_amount_usd` is optional free text (a number is accepted and stored as text) for follow-up only; it is not a pledge, payment record or transaction.
- Returns `201` with the inquiry ID, kind, initial `new` status and creation time.

### Public contact form integration

- The existing `POST /api/v1/contact` continues sending eligible messages to `CONTACT_TO`.
- Topics `partner`, `sponsor` and `donate` also create an inquiry with the submitter's name, email, message and original `source_topic`. `sponsor` maps to `sponsorship`; `partner` and `donate` map to `other` because a general donation is not necessarily a grant.
- Honeypot submissions do not create an inquiry or send email.
- Public contact-form inquiries (with contact identity and a source topic, and no `partner_id`) are hard-deleted by the hourly retention scan 90 days after submission, regardless of status. Partner-account inquiries are not subject to this rule. The public contact-form privacy notice must explain this storage and retention; teenagers may use the form.

### Admin inquiry management

- `GET /api/v1/admin/partner-inquiries` lists inquiries newest first. Optional `status` filters by `new`, `contacted` or `closed`; `limit` defaults to 20 and is capped at 100; `cursor` is the previous page's `next_cursor`.
- `PATCH /api/v1/admin/partner-inquiries/:id` accepts `{ "status": "contacted" }`. Setting `contacted` or `closed` records the current admin in `handled_by`; returning an inquiry to `new` clears it.
- Admin reads and status updates are audited. Responses include the original `source_topic` for contact-form records and may include submitter contact details for follow-up.

No card/payment details or transaction IDs are stored; `intended_amount_usd` is only free text and is never processed as a payment. HCB remains the donation/payment system of record.
