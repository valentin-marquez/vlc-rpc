---
"vlc-rpc": patch
---

Keep Discord Rich Presence connected after a rejected activity update and clean up replaced RPC clients during reconnects. Automatic reconnect retries now back off up to 60 seconds and keep trying until Discord becomes available again.
