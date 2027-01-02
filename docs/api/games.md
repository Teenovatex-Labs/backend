# Live quizzes (`/api/v1/games`)

Used by `teenovatex.org/games`. No accounts: a player is a nickname plus a random httpOnly cookie, and the host signs in with `GAMES_HOST_PIN` (1234 when unset). Send requests with `credentials: include`.

Questions, weights and feedback are in `src/content/games/<event>.ts`. They are never sent together: a question goes out without weights, and its feedback only after it is answered. To add an event, write its file, list it in `src/content/games/index.ts`, and add its entry to the frontend's `src/content/games.ts`.

| Route | Use |
| --- | --- |
| `GET /:event/me` | Status and this device's player |
| `POST /:event/join` `{ nickname }` | Joins once per device |
| `POST /:event/next` | The current question. Starts its clock the first time only |
| `POST /:event/answer` `{ question, option }` | `option` is the position shown, or null when time ran out. The first answer stands |
| `GET /:event/result` | Own score, strength and promise. The top three and claim code after the reveal |
| `POST /:event/typing` `{ id }` | A phone is choosing a nickname. Only a random id is sent, never the text |
| `GET /:event/board` | The projector: names while joining, the top eight while playing, no scores once closed, then the top three and places 4 to 10 |
| `POST /:event/host/login` `{ pin }` | Starts a 12-hour host session |
| `GET`, `POST /:event/host` | Host view and actions: `open`, `start`, `close`, `reveal`, `hide`, `reset`, `clear`, and `next` `{ to }`, which moves everyone who is behind up to question `to`; what they skipped scores 0 |

Points: an answer earns its weight, less up to 20% for the time taken. Ranking: score, then whoever submitted the last question first, then less answering time. An answer may arrive up to five minutes late because of a weak network; it counts, with the full 36 seconds as its time.
