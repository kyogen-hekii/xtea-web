# W14: actual XF100 NULL with RETURN_TO=MENU

Producer `b545ea64`; installed Driver 1.3.36 and source pin 1.3.34, both on approved Temurin 8u512-b09. Exact argv, runtime, inputs, immutable sources and unchanged original files are recorded in the capture.

Twelve cases per version cover KEYS/COLUMNS × live00/10/99 × pending/prefix. The actual XF000 caller passes MENU, calls a real populated XF100 listing, and resumes after original NULL/close and its own `returnTo(MENU)`. The native log shows an extra caller close before the explicit rollback and final close. This is not actual Session/menu activation. Constructor/presentation, initial parameter map and child construction are explicit seams.

Both Web routes preserve the public MENU map, context, caller continuation and typed sentinels. Independent source, prefix and replay checks pass. Existing **41** still differs: native preserves live10/99 and leaves pending99 uncommitted; Web resets00 and commits pending99. No new ID. 24 raw pointers (8 match,16 differ), two scopes (one match, one diff). Historical fabricated-field payloads and unknown commands are not requalified. Real menu/window admission remains missing.
