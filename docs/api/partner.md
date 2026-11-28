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

## Safeguarding decisions to confirm

- The issue did not specify the trend window; this implementation uses a rolling 12-calendar-month window and totals over that same window.
- “Labs created,” “events held,” and “classes run” are defined as non-hidden projects created, events whose start time has passed, and distinct classes with a session start in the month, respectively.
- The only available country source is the accepted application’s `country` field; country counts therefore exclude members without a linked application.
