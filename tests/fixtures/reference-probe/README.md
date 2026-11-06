# Historical probe-source snapshots

Generated from existing repository Git blobs, never from a Java run or from Web outputs. Each `.java` filename is its SHA-256. The owning capture's `o09Provenance.probe` records the original path, historical revision, snapshot path and digest. All recovered blobs were LF already, so repository line-ending normalization does not alter them.

The `.capture` file preserves the pre-provenance XF300 key evidence bytes referenced by the numeric probe; its historical digest must not be compared with today's additively annotated JSON. The opaque extension prevents a formatter from changing byte-pinned input.

These are read-only **unit inputs**, not compiled/executed test programs. Keeping them tracked makes ordinary provenance checks independent of Git history availability and compatible with the gate's tracked-input hash contract. Do not replace a historical snapshot with today's extended probe. The two earliest Driver capture hashes and the separate XF300 key probe could not be recovered from committed source history; their provenance remains explicitly unknown.

Original source methods, distribution JARs, GUI behavior and application data are not reproduced by these files. They preserve only the authored harness bytes whose hashes were recorded in historical captures.
