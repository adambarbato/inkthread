# Rollout checks

1. Start with one export worker. Pause its heartbeat for 30 seconds.
2. Confirm that the queue replaces the lease before the second worker starts.
3. Resume the original worker and verify that only one result is published.

[Inspect the expected sequence](../retry.steps.json)
