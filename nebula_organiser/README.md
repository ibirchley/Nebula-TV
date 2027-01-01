# Nebula Organiser

Keeps your Sky-style channel list and a tidy TV guide, and serves them to every Nebula TV.

1. Start the add-on and open **Nebula Organiser** from the sidebar.
2. **Settings & TV links**: enter your IPTV provider's server, username and password, pick your region, and tap **Save and refresh**.
3. Copy the **At home** link into Nebula: Settings → Playlists → add an M3U playlist.
4. To use it away from home, install the **Tailscale** add-on and use the **Away from home** link with your Tailscale address.

Your provider login stays inside this add-on. The TV links carry a private key; make a new one if a link is ever shared.

## Using it on your phone

- **My list**: each group is a section you can fold. Drag ⠿ to reorder channels (numbers follow the order inside a group) or drag onto another group to move a channel there (it keeps its number). Drag a group's ⠿ to change the group order on the TV. Tap a number or name to change it; if the number is taken you can swap the two.
- **Add**: search everything at your provider, or add a whole provider group in one tap. Numbers are picked for you and never clash with Sky's.
- **Tidy up**: match missing guides, remove duplicates, renumber a group.
- **Setup**: the 6-digit code for adding a TV, countries, and your provider login. *Run the setup wizard again* starts from the beginning.

## Numbers

- Sky channels use Sky's numbers for your region (101–999).
- **USA** uses DirecTV's numbers plus 1000 (CNN 1202, ESPN 1206); ones DirecTV doesn't have can go in the 1900s.
- **Ireland, Canada, Australia, New Zealand** start at 2001, 2101, 2201 and 2301. Other countries get the next free block from 2401.

## Guide and logos

- Channels your provider has no listings for are filled in from the free epgshare01 guides (and EPGTalk for US local stations). You can add your own XMLTV links under **Setup → Guide and logos**.
- The guide sent to the TVs only has your channels, from now up to the number of days you choose (7 by default), so it's small and quick to load.
- Better logos come from tv-logos and iptv-org. They're downloaded once, shrunk to TV size and served from Home Assistant. Tap ⋯ on a channel to pick a different logo.
- Nebula TV (build 294 or later) doesn't fetch guides or logos itself for a playlist added with the Nebula Organiser code.

## A TV with a VPN on it

If a TV can't reach Home Assistant (for example Surfshark routes Nebula through the VPN), add it under **Setup → Send to TVs** with its address and Nebula's control key. Home Assistant then sends the list, guide and logos to Nebula, and Nebula adds the playlist by itself. It's sent again whenever something changes. Needs Nebula TV build 295 or later, opened at least once since the TV started.

## Films and series

The **Films** tab lists your provider's film and series categories. Tick the ones to show on the TV, tap a name to rename it, and drag to set the order; *English-speaking only*, *Hide adult* and *Tidy names* do it in one tap. Nebula (build 296 or later) loads the films and series straight from your provider with those choices, and hides that login's live channels because your organised list has them.

The add-on also works out which titles are Netflix, Prime Video, Apple TV+, Disney+, HBO Max and Paramount+ originals (from Wikipedia's lists, once a day) and sends that to the TVs, so Nebula (build 300 or later) fills its streaming-service rows without looking them up itself. Without the organiser, Nebula's own *Find streaming originals online* setting does it as before.

## Channel check

Every night at about 4 am (and whenever you tap **Tidy up → Check now**) Home Assistant tries each channel, one at a time, pausing while anyone is watching. A channel that doesn't play is swapped for a version from your provider that does. Turn on *Leave out channels with no working version* to drop the rest from the TVs. If Home Assistant can't play any channels at all (some broadband providers block IPTV servers without a VPN) it changes nothing and says so.

When a channel's best version stops working, the TVs get the best working spare straight away. Every 45 minutes the broken versions are tried again (best picture first), and the better one goes back to the TVs as soon as it plays.

Spare versions of each channel are sent too, so Nebula's **Versions** button (V while watching) lets you switch on the TV.

Nebula (build 298 and later) leaves the channel check, logos and free guides to the organiser when an organiser playlist is in use. With playlists loaded straight into Nebula, it does them itself as before.

## Two logins

Add a second username and password (same server) under **Setup → Provider and picture**. Nebula (build 299 or later) then has two connections on each TV: it watches on one and records, or shows a second picture, on the other, for channels, films and series. Under **Send to TVs**, choose which login each TV streams on first, so two TVs can each use their own. The channel check uses whichever login has a free connection.

## Films and series, ready-made

With *Prepare films and series here* on (Films tab), Home Assistant sends each TV a slim catalogue of just the categories you show, small posters for the top titles (3,000 by default), the sorting Nebula's library uses (versions, streaming services, genres) and details for those titles (plot, cast, episodes). Posters and details are fetched slowly at about 3 am so the provider isn't hammered, and catch up over a few nights. Nebula (build 301 or later) reads all of it from the TV itself; anything not prepared still comes from the provider as before.

## Sharing between TVs, live scores, Home Assistant

- **Share watching:** favourites, Continue watching, resume points, Watch later and reminders are passed between the TVs under *Send to TVs* every couple of minutes, using Nebula's own newest-wins merge. Needs Nebula build 302 or later.
- **Live scores:** the Sports centre's scores are fetched here, once a minute while a TV is on the Sports page and every 20 minutes otherwise, instead of by each TV.
- **Sensors:** `sensor.nebula_organiser_channels`, `sensor.nebula_provider_expiry`, `sensor.nebula_connections`, `sensor.nebula_tvs` and `binary_sensor.nebula_organiser_problem`.
- **Alerts** (Setup → Home Assistant): subscription ending within a week, the list not updating, and broken channels after the nightly check, sent with the service you choose (script.notify_family by default). Each alert also fires the event `nebula_organiser_alert`.

## Backups

Every night at about 2 am each TV under *Send to TVs* is backed up (settings, playlists, favourites, lists and history); two weeks are kept. *Restore* puts a TV back exactly as it was on that day; *Back up now* takes one straight away. Needs Nebula build 303 or later.

## Voice, Echo Hub and now playing

Each TV has `sensor.nebula_<tv>_now_playing` (channel or title, programme, paused…). Under **Setup → Home Assistant → Voice and Echo Hub**, pick the channels you want and copy the secret line and the `nebula_voice.yaml` package it makes. After a restart you get scripts like *Living room BBC One*, *Living room pause* and *Living room off*: add them in the Alexa app and say “Alexa, turn on Living room BBC One”, or put them on the Echo Hub.

## Buffering watchdog

Nebula (build 304 or later) reports every stall and failed stream. If one channel keeps buffering (3 stalls or 2 failures within 20 minutes) it's moved to a steadier version for six hours, then tried again. If several channels buffer at once, that's the connection (VPN or broadband), so nothing is moved and you get an alert instead. `sensor.nebula_stream_health` shows good / some buffering / struggling, the worst channels, stalls per login and what was moved today. Switches are under **Tidy up → Buffering watchdog**.

## VPN for the organiser

**Setup → VPN for the organiser**: paste a WireGuard file from Surfshark (surfshark.com → VPN → Manual setup → Router → WireGuard: generate a key pair, choose a location, download). Everything the organiser sends to your IPTV provider, the channel check included, then goes through Surfshark. Your home network, Home Assistant, Tailscale and the TVs are reached directly, and the rest of Home Assistant (Ring, Tado, Alexa) isn't affected. The internet is only reachable through the VPN, so if it drops nothing goes out without it, and the organiser waits until it's back. `binary_sensor.nebula_organiser_vpn` shows whether it's connected.

The add-on needs network admin rights for this, so Home Assistant shows a lower security rating for it.
