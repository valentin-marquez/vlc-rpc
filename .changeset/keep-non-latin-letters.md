---
"vlc-rpc": patch
---

Keep Japanese, Chinese, Korean, Cyrillic and other non-Latin letters when matching tracks and filing corrections. They were dropped, so オカメP was filed as "p" and an album named only in Japanese was not filed at all, which kept a correction from reaching the other songs of the same album. A correction made before this fix for such a file has to be made once more.
