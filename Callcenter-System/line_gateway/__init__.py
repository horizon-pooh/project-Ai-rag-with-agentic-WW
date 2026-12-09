"""④ LINE Gateway: the only part that holds LINE channel access tokens and talks to LINE (DESIGN §12, ขั้น 1).

Called by ② Core API only (service token). Never imports app/ or psycopg (tests/gateway G-15).
"""
