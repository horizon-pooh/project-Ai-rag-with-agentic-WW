"""① Webhook Receiver (DESIGN §12, ขั้น 3): LINE → API Gateway (IN) → here → ② /internal/events.

Separate from ② on purpose: it holds the channel secrets and nothing else, imports nothing from
`app` and has no database driver (W-11).
"""
