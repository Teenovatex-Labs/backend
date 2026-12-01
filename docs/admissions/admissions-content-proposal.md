# Admissions content proposal

**Status: DRAFT - owner approval required.** This document proposes applicant-facing questions and reviewer guidance for issue #42. It does not change application behavior or approve any safeguarding or legal wording.

## Proposed application sections

Keep the application accessible to applicants with different levels of experience. Do not require certificates, a finished project, specialist vocabulary, or polished writing.

1. **About you** - name, email, date of birth, country and city, school, and education level, as currently collected by the application.
2. **Background** - What would you like the team to know about what you enjoy learning or doing?
3. **Interests** - What topics, problems, or activities make you curious? What would you like to explore next?
4. **Skills and experience** - What have you tried, practised, helped with, or learned? Small attempts count; it is fine not to have a finished project.
5. **Motivation** - Why would you like to join TeenovateX? What would you hope to learn or contribute?
6. **Contribution and collaboration** - What is one way you might help another member or contribute to a group?
7. **Expectations and commitment** - What do you hope the community will be like, and what time can you realistically make for it?
8. **Thinking questions** - Use a small set of open prompts, for example:
   - Describe something you tried to build, organise, or learn without being asked. What was your first step?
   - What is an interesting problem you would like to solve, and who does it affect?
   - Tell us about a time something did not work. What did you try next?
   - What would you do if nobody around you was working on the thing that interests you?

The form may ask follow-up questions for clarification. Applicants should be able to answer in plain language and should not be asked to disclose unnecessary sensitive information.

## Proposed reviewer rubric

The current backend rubric uses these six criteria and weights. This proposal documents them; it does not change their values. Review each criterion from 1 to 5, or mark **insufficient evidence** and seek clarification where appropriate. A weighted score is an aid, not an automatic decision.

| Criterion | Weight | Look for |
|---|---:|---|
| Curiosity and creativity | 20% | Questions, independent exploration, and interest in how things work |
| Initiative and action | 25% | Reasonable attempts and small steps, not the size or success of a project |
| Growth mindset | 20% | Learning from feedback, mistakes, and trying another approach |
| Collaboration and community | 15% | Respect, listening, shared responsibility, and helping others |
| Motivation and commitment | 10% | Genuine interest and a realistic plan to participate |
| Problem-solving and impact | 10% | Noticing a problem and reasoning about practical ways to improve it |

Do not score applicants higher for prestige, money, certificates, expensive tools, polished writing, extroversion, or prior achievements. Do not treat missing evidence as a low score. A human reviewer makes every decision; AI output is not a decision or recommendation.

## Proposed decision email text

These are content drafts. The existing email implementation remains unchanged.

### Acceptance

> **Subject:** Your TeenovateX application
> Thank you for applying. We are pleased to offer you a place in TeenovateX. The next step is to create your account using the private, single-use invitation sent to this email address. If parent or guardian confirmation is required for your application, account activation must wait until that confirmation is complete. Please contact the team if you need help.

### Decline

> **Subject:** An update on your TeenovateX application
> Thank you for taking the time to apply. We are not able to offer you a place in this round. This decision is not a judgement of your potential. You may apply in a future window if applications reopen. If the team has included a note, it is intended to be constructive and does not change the decision.

## Proposed code of conduct

Applicants and members are expected to:

- Treat other people respectfully, including when disagreeing or giving feedback.
- Respect privacy and boundaries. Do not share another person's private information, account, or messages without permission.
- Keep interactions age-appropriate. Tutors communicate with students only in the supervised class context described by the safeguarding policy; no private tutor-to-student messages.
- Avoid harassment, discrimination, threats, pressure, or unwanted contact.
- Ask before using or sharing another person's work, and give credit where it is due.
- Raise safety concerns through the designated reporting route instead of investigating or forwarding harmful material.

The safeguarding lead should confirm the final rules, reporting route, and consequences before publication.

## Consent and privacy notice drafts

> **DRAFT - requires counsel review**
>
> TeenovateX collects information needed to review and administer applications, which may include your name, email, date of birth, country and city, school and education level, interests, skills, answers, links or files you choose to provide, and reviewer notes. Access to applications is limited to authorised admissions staff and staff access is logged.
>
> Application answers may be processed by third-party AI services to help select or adapt questions. AI does not make admissions decisions. Copies processed by a provider may not be removable by TeenovateX. Do not include information you do not need to share.
>
> You may withdraw an application and request deletion through the process provided by TeenovateX. Retention and deletion periods depend on the application outcome and programme rules. The draft application deletion period and the effect of withdrawal require owner confirmation.

> **DRAFT - requires counsel review**
>
> If a parent or guardian confirmation is required for an accepted applicant, the guardian can review the applicable information and confirm or withdraw using the private link sent by TeenovateX. Confirmation is not a substitute for any other consent required by local law. The age threshold, timing of processing before confirmation, and final wording must be reviewed for each applicable jurisdiction.

These drafts reflect the current repository safeguarding notes: the configured guardian threshold defaults to 16, accepted applicants below the configured threshold need confirmation before activation, and counsel has not confirmed the threshold by country, processing before consent, provider terms, or final consent wording. **This proposal does not claim legal approval or compliance.**

## Decisions requested

- [ ] @Anasabubakar: approve or edit the application sections and thinking prompts.
- [ ] @Anasabubakar: confirm whether the existing six-criterion rubric and weights are the intended reviewer rubric.
- [ ] @Anasabubakar: approve or edit the acceptance and decline message drafts.
- [ ] @Anasabubakar: approve or edit the proposed code of conduct and identify the final reporting route.
- [ ] Counsel: review both consent and privacy drafts, explicitly marked **DRAFT - requires counsel review**.
- [ ] Counsel and owner: confirm guardian age thresholds by jurisdiction and whether any application processing may happen before required confirmation.
- [ ] @Anasabubakar: confirm application-draft and declined-application retention and deletion periods.

No application code, email templates, database schema, or API behavior is changed by this proposal.
