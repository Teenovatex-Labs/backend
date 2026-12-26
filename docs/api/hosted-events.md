# Hosted events API

Status: built. Base path `/api/v1/hosted-events`. Schemas: `src/schemas/hostedEvents.ts`.

The event platform: public pages on `events.teenovatex.org`, run from Admin > Events. It is separate from the member app's older `/events` RSVP feature.

## Access
| Who | How | May do |
|---|---|---|
| Anyone | no sign-in | see published events, register |
| Guest | link in their email (`ticket/:token`) | see the ticket, reply, cancel, leave feedback |
| Signer | link in their email (`sign/:token`) | read, sign or decline one document |
| Door only | `EventOrganizer.role = checkin` | one event: names and check-in, never contact details |
| Event organizer | `EventOrganizer.role = cohost` | one event: everything except delete, duplicate and emailing past guests |
| Staff | `events.manage` | every event |

Being an organizer does not change a member's account role. People with no part in an event get 404.

## Rules worth knowing
- An event cannot be published without a cover (`COVER_REQUIRED`).
- Guests are private by default: the public page shows a count, and only the first name and initial of guests who ticked "show my name".
- Only "under 18 or not" is stored, never a date of birth. A minor needs a parent or guardian, who signs for them.
- Registering an address that is already listed gives the same answer as a new one.
- Sending a document freezes it. Guests confirmed later receive it automatically. The signed PDF ends with a certificate page (who, when, IP address, browser, hash of the original).
- Questions are set per event (`questions`): text, long, select, multi, checkbox, phone or link. Several choices are stored one per line. Invited guests answer when they accept.
- `GET /manage/people` lists everyone who has ever registered (staff only). They are kept when an event is deleted; `DELETE /manage/people/:email` forgets someone.
- Files are kept in PostgreSQL, so they are covered by the nightly backup.
- Correcting a parent's email re-sends unsigned forms and disables the old link.
- All email goes through the `event_mail` queue, at most `EVENT_EMAIL_DAILY_LIMIT` in 24 hours.

## Settings
`GMAIL_USER` and `GMAIL_APP_PASSWORD` send event email from that account; without them Resend is used. `EVENTS_URL`, `ADMIN_URL` and `EVENT_EMAIL_DAILY_LIMIT` have production defaults. The origin of `EVENTS_URL` is always allowed by CORS.
