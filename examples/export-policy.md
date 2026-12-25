# Should stalled exports retry automatically?

**Decision requested** · Pilot one automatic retry for background CSV exports. Keep interactive downloads on the current path.

## Why change this?

A worker can disappear halfway through an export. Today a customer has to notice the stalled job, cancel it and start again. We can recover the work without publishing two results.

## Proposed behavior

Retry once **after 30 seconds** without a heartbeat. The queue must replace the original lease before dispatching a second worker.

![A missed heartbeat leads to lease replacement and one retry](retry.svg)

[Walk through the retry](retry.steps.json)

A worker that finishes late may upload a temporary object. Only the worker holding the current lease can publish the final download link.

## Race to review

```mermaid
sequenceDiagram
    participant A as Original worker
    participant Q as Queue
    participant B as Replacement
    Q->>A: Grant lease 1
    Note over Q: 30 seconds without a heartbeat
    Q->>B: Grant lease 2
    A->>Q: Publish with lease 1
    Q-->>A: Reject stale lease
    B->>Q: Publish with lease 2
    Q-->>B: Accept result
```

## Pilot criteria

| Signal | Proposed limit | Response |
| --- | ---: | --- |
| Duplicate downloads | 0 | Stop the pilot |
| Additional compute | 5% | Lower the retry rate |
| Recovery time | 90 seconds | Review queue latency |

[Detailed rollout checks](sections/rollout.md "include")

## Questions for reviewers

- Is 30 seconds enough for our slowest workers?
- Should we count the timeout from dispatch or from first heartbeat?
- Who owns cleanup of temporary objects when a lease expires?

## Rollback

Disable new retries, let existing workers drain, and keep validating leases until no replacement jobs remain.
