# W12: original scalar lookup, calendar and date-format outcomes

Research only. Raw capture: `driver-session-scalars-1113a-reference.json`; committed input: `tests/fixtures/o09-session-scalars-input.xml`. Approved **Temurin8u512-b09**, actual Driver1.3.36 and compiled1.3.34 (`6c077773`), original hashes/argv/input hashes and untouched originals are retained in the envelope. No Java dependency is introduced into product or ordinary tests.

Final producer **3236f918** precedes this capture. Immutable snapshot: `tests/fixtures/reference-probe/3fdcdeb51bbe3cf7fa574c7fae834735cc587401dd0b425300fe835cef448d44.java`. Earlier concrete producer triage: qualify reflection Method, decode native semicolon composite key lists, preserve Float32 bits/widened exact value, then discover and execute distribution formatDate overloads and qualify current-day fallbacks. Superseded unregistered captures remain in ignored scratch; no old evidence was manually repaired.

RV06: all recorded input assets are checked by the shared provenance guard. Historical XML is byte-pinned at `tests/fixtures/reference-probe/843ae713b138e251ab27baffcb3cfff9045200ed12fd50aa91feb42db675cfcf.xml`; both Web routes read and hash-check those immutable bytes. Envelope/catalog hashes changed without recapture or business-payload changes. Ordinary per-XML mutations prove stale/missing/malformed inputs cannot qualify.

## Method boundary

86 immutable cases reproduce the six configured rate/tax/classification signatures, exact selector missing/duplicate/malformed inputs, fiscal boundaries, leap/calendar states and date formats. Actual Nashorn invokes real Session methods. Generic input DDL stores numeric/date lookup columns as **text**, matching SQLite reader backing representation so deliberate corruption is representable. Metadata stays typed. This is lookup/read behavior, **not Derby NUMERIC/DATE DDL or corrupted-value write admission compatibility**. Complete actual rows before/after every call are retained and compared. Float results preserve raw32 bits and exact widened value, not a shortened decimal lexeme mistaken for a new difference.

Native and Web each use fresh synthetic DBs. Fixture SQL identifiers map generically to physical tables; only declared fixed-CHAR padding is canonicalized after owned raw setup. Numeric/date strings are not parsed, rounded, defaulted or cleaned by that adapter. Both saved/applied Web definition routes execute the actual public XF000 scalar expression.

Scalar methods are synchronous/read-only. Caller cancellation, connection conflict and rollback are not invented scalar operations: core/W03/I05 retain those owner contracts. Missing/empty native calendar constructor state is explicitly the real empty offDateList; GUI/login/calendar loading are not executed. Configured empty Web calendar is a real empty metadata table, distinct from missing configuration.

Sources: `Session.java:1596–1715,2176–2189,2253–2370`, plus actual shared `XFUtility` date formatter; published help/source positions remain in the version map. Normal6-signature values, native parse refusals and every captured before/after row effect are directly read, not Web-derived oracles.

## Newly measured original-version delta

**Distribution1.3.36 has public Session.formatDate(String) and formatDate(String,String); pinned1.3.34 does not.** Approved javap confirms signatures; immutable reflection and actual two-argument Nashorn calls prove presence/behavior versus absence. Do not extrapolate source absence to the distribution. All16 valid format meanings are additionally measured through actual shared XFUtility on both versions and through the actual distribution public API. The thirteen invalid-input pinned public API counterparts remain unavailable/non-comparisons, never fabricated helper overloads.

Native date fallback cases include the actual before/after local day, timezone and locale; capture refuses a midnight crossing. Desired-native alarms compare each runtime's own clock relationship for undefined/year0 fallbacks, not an old hard-coded date. This does not authorize replacing invalid inputs with today in product.

## FIX-1113b disposition (after capture)

16/19/20 and bounded18/21 outcomes now have ordinary two-route captured-value assertions.17's four duplicate lookups and18's integer overflow remain explicit D16(a) category1 refusal differences, never native passes.18's uncategorized tied-tax result is also an unordered-selection difference under17's contract, not a portable scalar coercion.21's undefined/year0 current-day substitutions now have ordinary empty-Web-result assertions as deliberate D18(a) differences under [ADR 0009](../adr/0009-original-defects-and-resource-limits.md); captured native current-day relations remain independently asserted. Mixed-separator/unparsed strings likewise stay empty, without refusal or fabrication. No capture/probe/artifact or native expected value was changed. [Task/evidence](../tasks/FIX-1113b.md).

## Findings at capture time (historical)

| ID | Measured difference |
| --- | --- |
| **O09-1113A-16** | Missing/configured-malformed lookups return measured0/empty/annual fallback/partially selected value while Web refuses. Includes absent currency/year, empty/wrong control configuration, malformed monthly rate, malformed annual fallback (native1.125), malformed tax rate0, invalid stored tax date selecting8, wrong classification table empty. |
| **O09-1113A-17** | Duplicate annual/monthly/tax/classification rows produce an actual selected native row; Web rejects ambiguity. Captured tax duplicate returns10; no fixed selection order is generalized. No invented first-row ordering rule. |
| **O09-1113A-18** | Native scalar coercion/lenient argument handling or uncategorized lookup returns values where Web validates/refuses: string year, zero/13 period, empty currency, invalid calendar date, uncategorized tax (native4) and int overflow (native -171798688). Integer/Double provenance permission does not waive changed values. |
| **O09-1113A-19** | Native missing calendar uses empty-list arithmetic (leap offset,2 days,false); Web requires configured CalendarTable. Actual configured-empty controls match. |
| **O09-1113A-20** | Actual formatter/distribution API renders pre-era1868-09-07 as Meiji01; Web refuses era range. Not merely different error text. |
| **O09-1113A-21** | Distribution public formatDate leniently normalizes malformed dates, falls back to the current day, or returns empty for unsupported format codes; Web refuses invalid date/code inputs. Null date visibly fails in both. These data/return outcomes need disposition, especially fabricated-clock values; D18's existing02/07 alarms stay unchanged. |

Unconfigured native classification metadata reaches inline **HeadlessException**; no post-dialog empty/default return is claimed. Both Web routes refuse, but that does not make the unavailable native continuation a match. Native error text/class equality is not required when both visibly refuse before writes; returned values/cancellation/data effects are never waived.

Readers: `application-o09-session-scalars.test.ts`, `o09-session-scalars.ts`. Every case has an ordinary full-data/read control independent of its desired-native value alarm.180 raw pointers include172 case observations plus eight environment/reflection/scope context values. Inverted successes remain differences; unavailable pinned members, context metadata and inline-modal continuation stay explicit non-comparisons/unread observations. Full task/check evidence and physical-value residuals are in `docs/tasks/O09.md`.
