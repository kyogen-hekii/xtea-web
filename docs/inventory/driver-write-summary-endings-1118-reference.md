# O09: XF310 Save-time after-summary phases

Producer `5ededde8`, installed Driver 1.3.36 and source pin 1.3.34, approved Temurin 8u512-b09; exact argv/input/runtime hashes and unchanged originals recorded in the capture.

24 cases per version: header BU-AS, current-detail BU-AS and new-detail BC-AS × normal, script exception, rule cancel, live99 × pending/prefix. Original XF310 loads actual header/detail/reference data, uses actual row preparation and Save validation/AS/generated UPDATE or INSERT, and returns to an actual XF000 caller. Constructor/presentation, declared edits/new-row values, and Session child construction are the seams. The shared rule condition separates Save-time header BU-AS from entry BU-AS. This is not CHECK-only, detail removal, or attended window behavior.

Both real Web routes consume complete data/traces/maps. Positive and live99 cases commit the primary and audit rows; prefix and final rollback agree on failure/cancel. Existing **51** extends: native AS exception rolls back and returns99 to the continuing caller, but Web retains the aggregate with the exact phase error. Existing **53** extends: native cancel returns20, Web21, with rollback and other map members/phase trace matching. Three scopes (1 match,2 diff), 48 raw (24 match,24 diff). No new finding or disposition.
