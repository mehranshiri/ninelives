# Signal tokens live in the journal, and a duplicate delivery answers 200

The token is minted at suspension, stored only in the `suspended` event, bound to `(job, step)`, and usable once. A second delivery answers `200 {"applied":false}` rather than an error, because a webhook sender is entitled to retry and a non-2xx would make it retry harder. When two deliveries race, the loser's append raises `ConflictError`, and the endpoint catches it, re-checks whether the token is now spent, and answers with the same duplicate response.

## Considered Options

- **A separate tokens table.** A second store to keep consistent with the journal, in a system whose premise is that there is only one.
- **409 for duplicates.** Honest HTTP, wrong operationally: it turns an ordinary retry into an error the sender will act on.
- **HMAC signing and expiry.** Out of scope, and named as a production gap rather than pretended away.

## Consequences

Token lookup scans `suspended` events and JSON-parses each payload, with no index and no uniqueness constraint, so cost grows with total suspensions and a collision would resolve to the first match. Acceptable at demo scale, wrong shape for a multi-tenant service.
