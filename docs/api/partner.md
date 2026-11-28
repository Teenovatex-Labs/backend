# Partner impact API

## `GET /api/v1/partner/impact`

- Access: authenticated partner or admin with `partner.read`.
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

## `GET /api/v1/partner/showcase`

- Access: authenticated partner or admin with `partner.read`.
- Audit: every authenticated request writes `partner.view`, including requests denied by the permission gate.
- Returns only projects with `showcase_opt_in: true` and `hidden: false` whose owner is an active member. Opting out or deactivating an account removes a project from this response immediately.
- The projection contains the project slug (for opening its detail route), name, short description, category, cover URL, tags, public links and `display_name`. It does not include project IDs, full descriptions, owner IDs, email addresses, or other profile fields.
- `display_name` is the owner's username only when `settings.public_profile` is true; otherwise it is `a TeenovateX builder`.

```json
{
  "projects": [
    {
      "slug": "solar-study-lab",
      "name": "Solar Study Lab",
      "short_description": "A small solar-powered study light",
      "category": "engineering",
      "cover_url": null,
      "tags": ["solar", "prototype"],
      "demo_url": null,
      "github_url": "https://github.com/example/solar-study",
      "tx_post_url": null,
      "display_name": "a TeenovateX builder"
    }
  ]
}
```

## `GET /api/v1/partner/showcase/:slug`

- Access and audit: same as the showcase list.
- Returns `{ "project": <showcase projection> }`; a hidden, opted-out, or unknown project returns `404 NOT_FOUND`.

## Member opt-in

The project owner toggles sharing with `PATCH /api/v1/projects/:id`:

```json
{ "showcase_opt_in": true }
```

Only the owning member can toggle it. Enabling sharing requires an active member account with a confirmed birth date; members below the configured guardian threshold must also have a confirmed guardian consent linked to their accepted, non-test application. Disabling sharing clears the opt-in timestamp and actor and takes effect immediately. Invalid values return `400 VALIDATION_ERROR`; ineligible users receive a specific `403` code (`AGE_REQUIRED`, `AGE_RESTRICTED`, `MEMBERSHIP_INACTIVE`, `ACCOUNT_SUSPENDED`, or `GUARDIAN_CONSENT_REQUIRED`). Transitions are recorded in the audit log as `project.showcase.opt_in` or `project.showcase.opt_out`.

## Moderator removal

Moderators and admins can force-remove a project using the audited moderation hide endpoint, `POST /api/v1/admin/moderation/lab/:id/hide`. Hidden projects are excluded from the partner showcase. This endpoint is supplied by issue #14 and should be merged before this showcase change.

## Safeguarding decision to confirm

- The toggle enforces the current configurable guardian-consent threshold (default age 16). Counsel has not resolved whether consent must instead be required for all under-18 members in every operating country; this implementation does not claim that broader rule has been approved.

## Impact calculation decisions to confirm

- The issue did not specify the trend window; this implementation uses a rolling 12-calendar-month window and totals over that same window.
- “Labs created,” “events held,” and “classes run” are defined as non-hidden projects created, events whose start time has passed, and distinct classes with a session start in the month, respectively.
- The only available country source is the accepted application’s `country` field; country counts therefore exclude members without a linked application.
