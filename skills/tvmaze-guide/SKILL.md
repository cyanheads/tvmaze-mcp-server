---
name: tvmaze-guide
description: Use the tvmaze_* tools to identify same-name shows, browse by genre and carrier, find premieres, check a schedule against a viewer's calendar, or verify season and episode credits.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.2"
---

## Scope

Use TVmaze for television metadata, scheduled broadcasts and releases, and recorded credits. It needs no API key. Use a playback catalog for viewing availability or subscription access.

## Identifiers

- Resolve a title with `tvmaze_search_shows` or an IMDb, TheTVDB, or TVRage show ID with `tvmaze_lookup_show`. A schedule row, premiere, indexed show or person's credit can also supply a TVmaze show ID. A translated title can lead to a different primary name. Confirm the alias in `tvmaze_get_show` under `akas`. An alias without a country applies in the original country.
- Read the season number from `tvmaze_get_show` for episode and season credit calls. The season's own ID appears as `subject_id` on season credits. Keep it distinct from the number that the tools take.
- Use the TVmaze episode ID from an episode list, schedule row, profile or next-episode result, or a person's guest credit. Pass it to the episode scope of `tvmaze_get_cast`.
- Get a TVmaze person ID from `tvmaze_get_cast` or a candidate from `tvmaze_get_person`. Check available identifying details before selecting a person when names collide.

## Gates

- Resolve same-name shows against a known premiere year or carrier before asking for the next episode or credits. A fuzzy rank or a single best title match is a lead. At the ten-match ceiling, use `tvmaze_find_shows` for an exact primary title, narrow the search or look up an external ID. A resolved show with no scheduled next episode supports “TVmaze lists no upcoming episode.” Its previous episode can show where the series left off.
- Before reporting a missing release, confirm the requested date and that `applied_feeds` includes every feed relevant to the question. Read partial-feed notices and retry any missing feed needed for the answer. When scanning for a title across schedule rows, continue through the relevant pages before reporting a miss. Limit the conclusion to the feeds TVmaze returned.
- Check `subject` before citing a credit. The same number can identify an unrelated show and episode. A show's cast has no recurring-versus-guest flag. Person crew credits cover series jobs, so their absence cannot rule out episode directing or writing. Limit claims to the records TVmaze supplies.
- `local_time` converts TVmaze's premiere-feed instant (`airstamp`) into the requested timezone. When a carrier runs delayed regional feeds (such as US broadcast networks on Pacific time), `airtime` carries the carrier's local 24-hour clock label and `tvmaze_get_next_episode` adds a mismatch notice when the two clocks or dates differ at the episode's instant. Undated episodes report `time_known: false` with `airstamp`, `local_date`, and `local_time` omitted; do not invent a date or time.

## Workflows

### Browse the catalog or find an upcoming premiere

Use `tvmaze_find_shows` to rank a catalog selection, such as Danish-language crime series. Choose `language` for the language of the show and `country` for a carrier's country. When the index is building, keep the server running and retry after a few minutes. Check `synced_at`, refresh notices and the unrated count before comparing rankings.

Use `tvmaze_find_premieres` for new or returning shows across upcoming programming dates. Its country filter also includes global web services. Read the snapshot date and omission count. A missing first episode or a year-numbered season can leave a show out. Check the show's own profile and schedule before concluding there is no premiere.

### Find a release on a named channel

Choose the feed for the service and country in the question. When the relevant coverage spans linear, local web and global web, request all three for that country. On an empty channel result, read the retry guidance and browse without the channel filter if the exact name is uncertain. The filter matches the recorded network or web-channel name, so check both carriers even if the row displays just one as its channel.

### Find an episode by the viewer's calendar date

Start with `air_date` one day before the viewer's date and `air_date_to` one day after. Pass the viewer's timezone and include specials when relevant. Read all pages and compare `local_date` on timed episodes. Widen the window if an overnight slot and the timezone shift could span two days. For an untimed episode, preserve the source date when available and report the time as unknown.

### Verify an episode credit

For one episode, pass its episode ID to `tvmaze_get_cast` with episode scope. For a whole season pass the show ID and season number with season scope. Include crew for directing and writing. A name can also match a character or role, so check the person ID on each hit. Look for main cast separately under show scope.

Starting from a person, select a `tvmaze_get_person` candidate and choose the credit kind. Pass `show_id` to restrict the list. Use newest-first guest credits for recent appearances and follow an episode ID back to its credits. Cast and crew ordering uses the series premiere, which can precede the person's work by years.
