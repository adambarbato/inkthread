# Retry stalled jobs

## Decision

Retry once **after 30 seconds** without a heartbeat. Give the replacement worker a new lease. Only the holder of the current lease may publish a result.

## Retry path

![A missed heartbeat expires the old lease before the queue dispatches a retry.](retry.svg)

[Step through the retry](retry.steps.json)

The queue replaces the lease before dispatch. A late result from the original worker is discarded even if it arrives before the replacement finishes.

## Trade-off

A shorter timeout recovers stalled jobs sooner but repeats more work when a healthy worker loses network access.

## Rollout

Start with the background export queue. Record the number of late results rejected and the time each job spends waiting for a retry.

[Read the rollout checks](./sections/rollout.md "include")

## Rollback

Disable new retries and allow current leases to finish. Keep lease validation enabled until the queue drains.
