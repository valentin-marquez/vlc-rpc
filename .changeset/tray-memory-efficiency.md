---
"vlc-rpc": patch
---

Reduce memory usage while the app sits in the system tray. Closing or minimizing to the tray now releases the window instead of keeping it hidden in the background, disabling hardware acceleration avoids an idle GPU process, and the cover preview cache is bounded and cleared when the window closes.
